from core.geography import haversine_m
from typing import AnyStr, Dict
import os, shutil
import json
import numpy as np
from matplotlib import pyplot, cm
from mpl_toolkits.mplot3d import Axes3D
import datetime
import astropy.units as u
from astropy.time import Time
from core import camera
from workflows import XMPtext
from core import metadata_tools
from db import DBshoots, DBsqlstatements
from core import formatters
from core import astropytools


def cam_calibration():
    workingpath = os.path.join(os.getcwd(), 'working')
    image_path = os.path.join(workingpath, 'calimage.jpg')
    measurements_path = os.path.join(workingpath, 'calibration-measurements.json')
    if os.path.isfile(measurements_path):
        with open(measurements_path, encoding='utf-8') as measurements:
            cam_AWIMtag, filename = camera.generate_camera_AWIM_from_json(image_path, json.load(measurements))
        filename = 'output_cal cam_awim.json'
    else:
        cal_file_path = os.path.join(workingpath, 'calspreadsheet.xlsx')
        cam_AWIMtag, filename = camera.generate_camera_AWIM_from_calibration(image_path, cal_file_path)

    file_path = os.path.join(workingpath, filename)
    with open(file_path, 'w') as json_file:
        json.dump(cam_AWIMtag, json_file, indent=4, sort_keys=True)

    return


def generate_metatext_files():
    workingpath = os.path.join(os.getcwd(), 'working')
    for file in os.listdir(workingpath):
        file_path = os.path.join(workingpath, file)
        metadata_dict = metadata_tools.get_metadata(file_path)
        file_base = os.path.splitext(file_path)[0]
        json_file_name = file_base + '.json'
        with open(json_file_name, "w") as text_file:
            json.dump(metadata_dict, text_file, indent=4, sort_keys=True)

    return


def add_camfilenames_todb() -> None:
    workingpath = os.path.join(os.getcwd(), 'working')
    camera_filenames = sorted({
        stem for stem, extension in (os.path.splitext(name) for name in os.listdir(workingpath))
        if extension.lower() in ('.jpg', '.png', '.jpeg')
    })
    DBsqlstatements.insert_camfilenames(camera_filenames)


def generate_image_tags(group_id: AnyStr) -> None:
    photos = DBsqlstatements.get_batch_photos(group_id)
    saved_calibration = DBsqlstatements.get_batch_calibration(group_id)
    calibration_id = saved_calibration['calibration_id'] if saved_calibration else None
    workingpath = os.path.join(os.getcwd(), 'working')
    image_paths = {}
    calibration_paths = []
    for filename in sorted(os.listdir(workingpath)):
        stem, extension = os.path.splitext(filename)
        path = os.path.join(workingpath, filename)
        if 'cam_awim.json' in filename.lower() and os.path.isfile(path):
            calibration_paths.append(path)
        elif extension.lower() in ('.jpg', '.png', '.jpeg') and os.path.isfile(path):
            image_paths.setdefault(stem, []).append(path)

    if saved_calibration:
        camera_tag = json.loads(saved_calibration['awimTag'])
    else:
        if len(calibration_paths) != 1:
            raise ValueError('Select a saved calibration for the batch or supply one camera AWIM calibration JSON file in working/.')
        with open(calibration_paths[0]) as calibration_file:
            camera_tag = json.load(calibration_file)

    planned = []
    claimed = set()
    for photo in photos:
        reference = json.loads(photo['CameraReference'] or '{}')
        camera_filenames = reference.get('candidateImageStems', [])
        if not isinstance(camera_filenames, list) or any(
            not isinstance(name, str) or not name.strip() for name in camera_filenames
        ):
            raise ValueError(f"Invalid candidate image stems for photo {photo['photo_id']}.")
        if photo['UploadedFilename']:
            uploaded_filename = photo['UploadedFilename']
            stem = os.path.splitext(uploaded_filename)[0]
            matches = [path for path in image_paths.get(stem, [])
                       if os.path.basename(path) == uploaded_filename]
        else:
            matches = [path for stem in set(camera_filenames) for path in image_paths.get(stem, [])]
        if not matches:
            print(f"No working image for photo {photo['photo_id']}: {camera_filenames}")
            continue
        if len(matches) != 1 or matches[0] in claimed:
            raise ValueError(f"Expected one unambiguous working image for photo {photo['photo_id']}.")
        image_path = matches[0]
        claimed.add(image_path)
        planned.append((photo, image_path))

    for photo, image_path in planned:
        camera_basename, extension = os.path.splitext(os.path.basename(image_path))
        source = metadata_tools.read_source_metadata(image_path)
        archive = metadata_tools.archive_source_metadata(source, os.path.basename(image_path))
        with DBshoots.transaction() as cursor:
            cursor.execute("SELECT SourceImageMetadata FROM photos_awim WHERE photo_id = ? FOR UPDATE", (photo['photo_id'],))
            current = cursor.fetchone()
            if current is None:
                raise ValueError(f"Photo {photo['photo_id']} no longer exists.")
            archive = metadata_tools.replace_source_archive(current['SourceImageMetadata'], archive)
            awim_tag, dev_dict = camera.generate_tag_from_exif_plus_misc(
                image_path, camera_tag, photo, require_matching_frame=calibration_id is not None,
                source_metadata=source, original_metadata=metadata_tools.archived_original_metadata(archive),
            )
            moment_capture = formatters.format_datetime(awim_tag['awim Capture Moment'], 'to string for filename')
            photo_basename = photo['Basename'] or (
                photo['SiteName'].replace(' ', '') + '-' + moment_capture + '-' +
                camera_basename.replace(' ', '').replace('_', '')
            )
            output_image = os.path.join(workingpath, photo_basename + extension.lower())
            output_tag = os.path.join(workingpath, photo_basename + '.json')

            with open(output_tag, 'w') as tag_file:
                json.dump(awim_tag, tag_file, indent=4, sort_keys=True)
            if os.path.abspath(image_path) != os.path.abspath(output_image):
                shutil.copy2(image_path, output_image)

            dev_dict['Basename'] = photo_basename
            dev_dict['awimTag'] = json.dumps(awim_tag, indent=4, sort_keys=True)
            DBsqlstatements.update_scratchpad(
                awim_tag, dev_dict, os.path.basename(image_path), cursor=cursor, calibration_id=calibration_id, source_metadata=archive,
            )


def lightroom_timelapse_XMP_process():
    XMPdirectory = os.path.join(os.getcwd(), 'working')

    # read XMP files
    columns_to_interpolate = ['crs Temperature', 'crs Tint', 'crs Exposure2012', 'crs Contrast2012', 'crs Highlights2012', 'crs Shadows2012', 'crs Whites2012', 'crs Blacks2012', 'crs Texture', 'crs Clarity2012', 'crs Dehaze', 'crs Vibrance', 'crs Saturation']
    XMP_snapshot, lapse_latlng = XMPtext.readXMPfiles(XMPdirectory, columns_to_interpolate)
    XMP2 = XMP_snapshot.copy()
    # set variables for sun and moon calculations
    moments_list = XMP2['exif DateTimeOriginal'].values
    moments_list = formatters.format_datetime(input_datetime=moments_list, direction='from list of ISO 8601 strings')
    print(lapse_latlng)
    # calculate sun and moon values
    sun_az_list, sun_art_list = astropytools.get_AzArts(earth_latlng=lapse_latlng, moments=moments_list, celestial_object='sun')
    moon_az_list, moon_art_list = astropytools.get_AzArts(earth_latlng=lapse_latlng, moments=moments_list, celestial_object='moon')
    # convert sun and moon values to day, night, twilight labels, format numbers, add to dataframe
    day_night_twilight_list = astropytools.day_night_twilight(sun_art_list, moon_art_list)
    sun_az_list = formatters.round_to_string(sun_az_list, 'azimuth')
    sun_art_list = formatters.round_to_string(sun_art_list, 'artifae')
    moon_az_list = formatters.round_to_string(moon_az_list, 'azimuth')
    moon_art_list = formatters.round_to_string(moon_art_list, 'artifae')
    XMP2['awim SunAz'] = sun_az_list
    XMP2['awim SunArt'] = sun_art_list
    XMP2['awim MoonAz'] = moon_az_list
    XMP2['awim MoonArt'] = moon_art_list
    XMP2['awim DayNightTwilight'] = day_night_twilight_list
    # concatenate new tags together with the old tags, comma-separated
    XMP2['awim CommaSeparatedTags'] = XMP2.apply(lambda x:'%s,%s' % (x['awim CommaSeparatedTags'], x['awim DayNightTwilight']), axis=1)
    # save dataframe to CSV file
    timenow = datetime.datetime.now()
    time_string = formatters.format_datetime(timenow, 'to string for filename')
    filename = f'XMP_step1 {time_string}.csv'
    filepath = os.path.join(XMPdirectory, filename)
    XMP2.to_csv(filepath)

    # write the comma-separated tags to the XMP files
    XMPtext.addTags(XMP_snapshot, XMP2, XMPdirectory)
    print('Completed step 1 labelling XMP files with celestial events.')

    XMP_snapshot, lapse_latlng = XMPtext.readXMPfiles(XMPdirectory, columns_to_interpolate)
    XMP2 = XMP_snapshot.copy() # this seems unnecessary since XMP2 is defined in the next line, but maybe reauired to prevent XMP2 from pointing to XMP_snapshot.
    print('Interpolating the dataframe of XMP values...')
    XMP2 = XMPtext.interpolate(XMP_snapshot, columns_to_interpolate)
    # save dataframe to CSV file
    print('Saving interpolated dataframe to CSV...')
    timenow = datetime.datetime.now()
    time_string = formatters.format_datetime(timenow, 'to string for filename')
    filename = f'XMP_step2 {time_string}.csv'
    filepath = os.path.join(XMPdirectory, filename)
    XMP2.to_csv(filepath)

    # write the new values to the XMP files
    XMPtext.write_values(XMP2, columns_to_interpolate, XMPdirectory)
    print('Completed step 2 interpolating between the keyframes and writing to XMP files.')


def parse_brightstar_text():
    workingpath = os.path.join(os.getcwd(), 'working')
    image_path = os.path.join(workingpath, 'V_50.txt')
    with open(image_path, 'r') as text_file:
        brightstar_str = text_file.read()
    brightstars_df = formatters.brightstar_text_to_dataframe(brightstar_str)

    save_path = os.path.join(workingpath, 'V_50 stars 2.csv')
    brightstars_df.to_csv(save_path, index=False)

    remarks_df = formatters.brightstar_remarks_to_dataframe(brightstar_str)
    save_path = os.path.join(workingpath, 'V_50 remarks.csv')
    remarks_df.to_csv(save_path, index=False)


def db_update():
    constellation_names = [('Andromeda','And'),('Antlia','Ant'),('Apus','Aps'),('Aquarius','Aqr'),('Aquila','Aql'),('Ara','Ara'),('Aries','Ari'),('Auriga','Aur'),('Bootes','Boo'),('Caelum','Cae'),('Camelopardalis','Cam'),('Cancer','Cnc'),('Canes Venatici','CVn'),('Canis Major','CMa'),('Canis Minor','CMi'),('Capricornus','Cap'),('Carina','Car'),('Cassiopeia','Cas'),('Centaurus','Cen'),('Cepheus','Cep'),('Cetus','Cet'),('Chamaeleon','Cha'),('Circinus','Cir'),('Columba','Col'),('Coma Berenices','Com'),('Corona Australis','CrA'),('Corona Borealis','CrB'),('Corvus','Crv'),('Crater','Crt'),('Crux','Cru'),('Cygnus','Cyg'),('Delphinus','Del'),('Dorado','Dor'),('Draco','Dra'),('Equuleus','Equ'),('Eridanus','Eri'),('Fornax','For'),('Gemini','Gem'),('Grus','Gru'),('Hercules','Her'),('Horologium','Hor'),('Hydra','Hya'),('Hydrus','Hyi'),('Indus','Ind'),('Lacerta','Lac'),('Leo','Leo'),('Leo Minor','LMi'),('Lepus','Lep'),('Libra','Lib'),('Lupus','Lup'),('Lynx','Lyn'),('Lyra','Lyr'),('Mensa','Men'),('Microscopium','Mic'),('Monoceros','Mon'),('Musca','Mus'),('Norma','Nor'),('Octans','Oct'),('Ophiuchus','Oph'),('Orion','Ori'),('Pavo','Pav'),('Pegasus','Peg'),('Perseus','Per'),('Phoenix','Phe'),('Pictor','Pic'),('Pisces','Psc'),('Piscis Austrinus','PsA'),('Puppis','Pup'),('Pyxis','Pyx'),('Reticulum','Ret'),('Sagitta','Sge'),('Sagittarius','Sgr'),('Scorpius','Sco'),('Sculptor','Scl'),('Scutum','Sct'),('Serpens','Ser'),('Sextans','Sex'),('Taurus','Tau'),('Telescopium','Tel'),('Triangulum','Tri'),('Triangulum Australe','TrA'),('Tucana','Tuc'),('Ursa Major','UMa'),('Ursa Minor','UMi'),('Vela','Vel'),('Virgo','Vir'),('Volans','Vol'),('Vulpecula','Vul')]
    for qms in constellation_names:
        qms = (qms[1],qms[0])
        print(qms)
        DBsqlstatements.db_temp(qms)


# ----- unknown below this line -----
# Would be nice to make this function work again to see the angular shape of lenses.
def display_camera_lens_shape(awim_dictionary):
    # open the object from a file, run its __repr__ method, use it to predict and plot its own predictions
    this_camera_filename = askopenfilename()
    camera_aim_pickle = open(this_camera_filename, 'rb')
    this_camera = camera_aim_pickle # used to be pickle.load
    camera_aim_pickle.close()

    this_camera.represent_camera()

    plot_dims = [160, 90]
    x_axis_px = np.linspace(0, this_camera.center_px[0], plot_dims[0])
    y_axis_px = np.linspace(0, this_camera.center_px[1], plot_dims[1])
    px_x_axis, px_y_axis = np.meshgrid(x_axis_px, y_axis_px)
    px_meshgrid = np.empty([plot_dims[1], plot_dims[0], 2])
    px_meshgrid[:,:,0] = px_x_axis
    px_meshgrid[:,:,1] = px_y_axis
    xyangs_predicted = this_camera.px_xyangs_models_convert(input=px_meshgrid, direction='px_to_xyangs')

    fig1, (ax1, ax2) = pyplot.subplots(1, 2, subplot_kw={"projection": "3d"})
    fig1.suptitle('x,y Angles from Pixels')
    ax1.set_title('x Angle')
    ax1.plot_surface(px_meshgrid[:,:,0], px_meshgrid[:,:,1], xyangs_predicted[:,:,0], cmap = cm.viridis)
    ax1.scatter(this_camera.ref_df['x_px'], this_camera.ref_df['y_px'], this_camera.ref_df['xang'], s=50, c='purple')
    ax2.set_title('y Angle')
    ax2.plot_surface(px_meshgrid[:,:,0], px_meshgrid[:,:,1], xyangs_predicted[:,:,1], cmap=cm.inferno)
    ax2.scatter(this_camera.ref_df['x_px'], this_camera.ref_df['y_px'], this_camera.ref_df['yang'], s=50, c='red')

    xang_axis = np.linspace(this_camera.xyangs_edges[3,0], this_camera.xyangs_edges[1,0], plot_dims[0])
    yang_axis = np.linspace(this_camera.xyangs_edges[2,1], this_camera.xyangs_edges[0,1], plot_dims[1])
    xang_axis, yang_axis = np.meshgrid(xang_axis, yang_axis)
    xyangs_meshgrid = np.empty([plot_dims[1], plot_dims[0], 2])
    xyangs_meshgrid[:,:,0] = xang_axis
    xyangs_meshgrid[:,:,1] = yang_axis
    px_predicted = this_camera.px_xyangs_models_convert(input=xyangs_meshgrid, direction='xyangs_to_px')

    fig2, (ax3, ax4) = pyplot.subplots(1, 2, subplot_kw={"projection": "3d"})
    fig2.suptitle('Pixels from x,y Angles')
    ax3.set_title('x Pixel')
    ax3.plot_surface(xyangs_meshgrid[:,:,0], xyangs_meshgrid[:,:,1], px_predicted[:,:,0], cmap = cm.viridis)
    ax3.scatter(this_camera.ref_df['xang'], this_camera.ref_df['yang'], this_camera.ref_df['x_px'], s=50, c='purple')
    ax4.set_title('y Pixel')
    ax4.plot_surface(xyangs_meshgrid[:,:,0], xyangs_meshgrid[:,:,1], px_predicted[:,:,1], cmap=cm.inferno)
    ax4.scatter(this_camera.ref_df['xang'], this_camera.ref_df['yang'], this_camera.ref_df['y_px'], s=50, c='red')

    pyplot.show()


def locations_cluster():
    auto_cluster_radius_m = 1000.0
    town_square_radius_m = 10000.0

    photos = DBsqlstatements.get_photos_with_coordinates()
    if not photos:
        return

    photo_ids = np.array([row['photo_id'] for row in photos], dtype=np.int64)
    latitudes = np.array([row['Latitude'] for row in photos], dtype=np.float64)
    longitudes = np.array([row['Longitude'] for row in photos], dtype=np.float64)

    update_rows_with_distance = []
    remaining_mask = np.ones(photo_ids.size, dtype=bool)

    town_square_rows = DBsqlstatements.get_location_centers('town_square')
    if town_square_rows:
        town_square_ids = np.array([int(row['loc_id']) for row in town_square_rows], dtype=np.int64)
        town_square_lats = np.array([float(row['CenterLatitude']) for row in town_square_rows], dtype=np.float64)
        town_square_lons = np.array([float(row['CenterLongitude']) for row in town_square_rows], dtype=np.float64)
        town_square_distances_matrix = haversine_m(
            latitudes[:, np.newaxis],
            longitudes[:, np.newaxis],
            town_square_lats[np.newaxis, :],
            town_square_lons[np.newaxis, :],
        )
        nearest_town_square_index = np.argmin(town_square_distances_matrix, axis=1)
        nearest_town_square_distance = town_square_distances_matrix[np.arange(photo_ids.size), nearest_town_square_index]
        town_square_mask = nearest_town_square_distance <= town_square_radius_m
        if np.any(town_square_mask):
            update_rows_with_distance.extend(
                (int(town_square_ids[loc_idx]), float(distance_m), int(photo_id))
                for photo_id, loc_idx, distance_m in zip(
                    photo_ids[town_square_mask],
                    nearest_town_square_index[town_square_mask],
                    nearest_town_square_distance[town_square_mask],
                )
            )
            remaining_mask[town_square_mask] = False

    auto_cluster_rows = DBsqlstatements.get_location_centers('auto_cluster')
    if auto_cluster_rows:
        remaining_indices = np.flatnonzero(remaining_mask)
        if remaining_indices.size > 0:
            auto_cluster_ids = np.array([int(row['loc_id']) for row in auto_cluster_rows], dtype=np.int64)
            auto_cluster_lats = np.array([float(row['CenterLatitude']) for row in auto_cluster_rows], dtype=np.float64)
            auto_cluster_lons = np.array([float(row['CenterLongitude']) for row in auto_cluster_rows], dtype=np.float64)
            remaining_lats = latitudes[remaining_indices]
            remaining_lons = longitudes[remaining_indices]
            auto_cluster_distances_matrix = haversine_m(
                remaining_lats[:, np.newaxis],
                remaining_lons[:, np.newaxis],
                auto_cluster_lats[np.newaxis, :],
                auto_cluster_lons[np.newaxis, :],
            )
            nearest_auto_cluster_index = np.argmin(auto_cluster_distances_matrix, axis=1)
            nearest_auto_cluster_distance = auto_cluster_distances_matrix[np.arange(remaining_indices.size), nearest_auto_cluster_index]
            auto_cluster_mask = nearest_auto_cluster_distance <= auto_cluster_radius_m
            if np.any(auto_cluster_mask):
                matched_photo_indices = remaining_indices[auto_cluster_mask]
                update_rows_with_distance.extend(
                    (int(auto_cluster_ids[loc_idx]), float(distance_m), int(photo_id))
                    for photo_id, loc_idx, distance_m in zip(
                        photo_ids[matched_photo_indices],
                        nearest_auto_cluster_index[auto_cluster_mask],
                        nearest_auto_cluster_distance[auto_cluster_mask],
                    )
                )
                remaining_mask[matched_photo_indices] = False

    remaining_indices = np.flatnonzero(remaining_mask)
    if remaining_indices.size == 0:
        DBsqlstatements.update_photo_locations_with_distance(update_rows_with_distance)
        return

    remaining_photo_ids = photo_ids[remaining_indices]
    remaining_latitudes = latitudes[remaining_indices]
    remaining_longitudes = longitudes[remaining_indices]

    lat0 = np.deg2rad(np.mean(remaining_latitudes))
    m_per_deg_lat = 111132.0
    m_per_deg_lon = 111320.0 * np.cos(lat0)
    x_coords = remaining_longitudes * m_per_deg_lon
    y_coords = remaining_latitudes * m_per_deg_lat
    xy = np.column_stack((x_coords, y_coords))

    def cluster_radius(indices: np.ndarray) -> float:
        cluster_points = xy[indices]
        center = cluster_points.mean(axis=0)
        distances = np.linalg.norm(cluster_points - center, axis=1)
        return float(distances.max())

    def split_cluster(indices: np.ndarray):
        if indices.size <= 1:
            return indices, np.array([], dtype=np.int64)

        cluster_points = xy[indices]
        center = cluster_points.mean(axis=0)
        dists = np.linalg.norm(cluster_points - center, axis=1)
        seed1_idx = int(np.argmax(dists))
        seed1 = cluster_points[seed1_idx]
        seed2_idx = int(np.argmax(np.linalg.norm(cluster_points - seed1, axis=1)))
        seed2 = cluster_points[seed2_idx]

        if seed1_idx == seed2_idx:
            return indices[:1], indices[1:]

        for _ in range(8):
            d1 = np.sum((cluster_points - seed1) ** 2, axis=1)
            d2 = np.sum((cluster_points - seed2) ** 2, axis=1)
            left_mask = d1 <= d2
            right_mask = ~left_mask
            if not left_mask.any() or not right_mask.any():
                sorted_idx = np.argsort(d1 - d2)
                half = indices.size // 2
                left_indices = indices[sorted_idx[:half]]
                right_indices = indices[sorted_idx[half:]]
                return left_indices, right_indices
            seed1 = cluster_points[left_mask].mean(axis=0)
            seed2 = cluster_points[right_mask].mean(axis=0)

        return indices[left_mask], indices[right_mask]

    pending = [np.arange(remaining_photo_ids.size, dtype=np.int64)]
    clusters = []
    while pending:
        current = pending.pop()
        if current.size == 0:
            continue
        if cluster_radius(current) <= auto_cluster_radius_m or current.size == 1:
            clusters.append(current)
            continue
        left, right = split_cluster(current)
        if left.size == 0 or right.size == 0:
            clusters.append(current)
            continue
        pending.append(left)
        pending.append(right)

    run_tag = datetime.datetime.utcnow().strftime('%Y%m%d%H%M%S%f')
    location_rows = []
    cluster_centers = []
    for cluster_idx, cluster in enumerate(clusters, start=1):
        center_lat = float(remaining_latitudes[cluster].mean())
        center_lon = float(remaining_longitudes[cluster].mean())
        location_name = f'auto_cluster_{run_tag}_{cluster_idx}'
        location_rows.append((location_name, 'auto_cluster', center_lat, center_lon))
        cluster_centers.append((location_name, center_lat, center_lon, cluster))

    DBsqlstatements.insert_locations(location_rows)

    inserted_rows = DBsqlstatements.get_locations_by_name_prefix(f'auto_cluster_{run_tag}_%')
    loc_id_by_name = {row['LocationName']: row['loc_id'] for row in inserted_rows}

    for location_name, center_lat, center_lon, cluster in cluster_centers:
        loc_id = loc_id_by_name.get(location_name)
        if loc_id is None:
            continue
        cluster_lats = remaining_latitudes[cluster]
        cluster_lons = remaining_longitudes[cluster]
        distances = haversine_m(cluster_lats, cluster_lons, center_lat, center_lon)
        update_rows_with_distance.extend(
            (int(loc_id), float(distance_m), int(remaining_photo_ids[idx]))
            for idx, distance_m in zip(cluster, distances)
        )

    DBsqlstatements.update_photo_locations_with_distance(update_rows_with_distance)
