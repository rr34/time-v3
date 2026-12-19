import os, shutil
import datetime
from fractions import Fraction
import pyexiv2
import PIL
from core import formatters


def get_metadata(image_file_path):
    metadata_src_type = os.path.splitext(image_file_path)[-1]
    # file_base = os.path.splitext(image_file_path)[0]

    if metadata_src_type.lower() == '.png': # todonext this case needs to be more inclusive
        png_file_1 = PIL.Image.open(image_file_path)
        png_text_dictionary = png_file_1.text

        if 'XML:com.adobe.xmp' in png_text_dictionary: # check for correct key for XMP data
            AdobeXML = png_text_dictionary['XML:com.adobe.xmp']
            metadata_dict = formatters.AdobeXML_to_dict(AdobeXML)
            metadata_dict['Metadata Source'] = 'Adobe XML from PNG file, flattened with simplified keys.'

            # txt_file_name = file_base + '.XML'
            # with open(txt_file_name, "w") as text_file:
            # 	text_file.write(AdobeXML)

        else: # this is for the few old awim png files I made where there was a separate text chunk for each parameter that results in a dictionary where the keys are awim
            metadata_dict = png_text_dictionary
            metadata_dict['origmeta metadata source'] = 'PNG text chunks, possibly from old awim tag method'

    elif metadata_src_type.lower() in ('.raw', '.arw', '.jpg', '.jpeg'):
        img_pyexiv2 = pyexiv2.Image(image_file_path)
        metadata_dict = img_pyexiv2.read_exif()
        img_pyexiv2.close()
        metadata_dict['Metadata Source'] = 'Exif using pyexiv2 from file of type ' + metadata_src_type

    else:
        metadata_dict = {}
        metadata_dict['Metadata Source'] = 'No metadata found.'

    return metadata_dict


def capture_moment_from_metadata(metadata_dict, tz_default=False, *, tz_offset_hours=None):
    """Return the camera metadata time in UTC and describe its source."""
    gps_date = metadata_dict.get('Exif.GPSInfo.GPSDateStamp')
    gps_time = metadata_dict.get('Exif.GPSInfo.GPSTimeStamp')
    if gps_date and gps_time:
        try:
            gps_day = datetime.datetime.strptime(gps_date, '%Y:%m:%d')
            hours, minutes, seconds = (float(Fraction(part)) for part in gps_time.split())
            if 0 <= hours < 24 and 0 <= minutes < 60 and 0 <= seconds < 61:
                moment = gps_day + datetime.timedelta(hours=hours, minutes=minutes, seconds=seconds)
                return formatters.format_datetime(moment, 'to string for AWIMtag'), 'EXIF GPSDateStamp and GPSTimeStamp'
        except (TypeError, ValueError, ZeroDivisionError, OverflowError):
            pass  # Try the original capture-time tags when GPS metadata is incomplete.

    exif_time = metadata_dict.get('Exif.Photo.DateTimeOriginal')
    xmp_time = metadata_dict.get('origmeta DateTimeOriginal')
    if not exif_time and not xmp_time:
        return False, False

    try:
        if exif_time:
            source = 'EXIF DateTimeOriginal'
            moment = datetime.datetime.strptime(exif_time.strip(), '%Y:%m:%d %H:%M:%S')
            offset = metadata_dict.get('Exif.Photo.OffsetTimeOriginal')
            if offset:
                tz = datetime.datetime.strptime(offset.strip(), '%z').tzinfo
                moment = moment.replace(tzinfo=tz)
                source += ' and OffsetTimeOriginal'
        else:
            source = 'XMP DateTimeOriginal'
            xmp_time = xmp_time.strip().replace('Z', '+00:00')
            if len(xmp_time) < 19:
                return False, False
            moment = datetime.datetime.fromisoformat(xmp_time)
    except (AttributeError, TypeError, ValueError):
        return False, False

    if moment.tzinfo is None:
        if tz_offset_hours is not None:
            offset = datetime.timedelta(hours=float(tz_offset_hours))
            moment = moment.replace(tzinfo=datetime.timezone(offset))
            source += ' adjusted with saved TZOffset'
        elif tz_default:
            moment = tz_default.localize(moment)
            source += ' adjusted with user-entered timezone'
        else:
            source += ' not adjusted for timezone, probably not UTC'
    if moment.tzinfo is not None:
        moment = moment.astimezone(datetime.timezone.utc)
    return formatters.format_datetime(moment, 'to string for AWIMtag'), source
