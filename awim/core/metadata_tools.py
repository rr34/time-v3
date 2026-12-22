import base64
import datetime
from fractions import Fraction
import json
from pathlib import Path
import re
import struct
import zlib
from xml.parsers.expat import ExpatError

import pyexiv2
import xmltodict

from core import formatters


# Bound metadata parsing independently from the image upload limit. An oversized
# archive is rejected explicitly rather than silently losing embedded records.
MAX_METADATA_BYTES = 8 * 1024 * 1024
PNG_SIGNATURE = b'\x89PNG\r\n\x1a\n'
ORIGINAL_TIME_FIELDS = {
    'datetimeoriginal', 'originaldatetime', 'originalcapturetime', 'datetimeofcapture',
    'capturetime', 'capturedatutc', 'datetaken', 'photodatetaken', 'dateacquired',
}


def encoded(data):
    return base64.b64encode(data).decode('ascii')


def exact(stream, length):
    value = stream.read(length)
    if len(value) != length:
        raise ValueError('The image ends inside a metadata record.')
    return value


def png_text(kind, data):
    keyword, value = data.split(b'\0', 1)
    if kind == 'tEXt':
        return {'key': keyword.decode('latin1'), 'value': value.decode('latin1')}
    compressed = kind == 'zTXt'
    encoding = 'latin1'
    if kind == 'iTXt':
        flag, method = value[:2]
        language, translated, value = value[2:].split(b'\0', 2)
        if flag not in (0, 1) or method != 0:
            raise ValueError('Unsupported PNG text compression.')
        compressed = flag == 1
        encoding = 'utf-8'
    elif value[0] == 0:
        value = value[1:]
    else:
        raise ValueError('Unsupported PNG text compression.')
    if compressed:
        decoder = zlib.decompressobj()
        value = decoder.decompress(value, MAX_METADATA_BYTES + 1)
        if len(value) > MAX_METADATA_BYTES:
            raise MetadataLimitError()
        if not decoder.eof:
            raise ValueError('Incomplete compressed PNG text.')
    return {'key': keyword.decode('latin1'), 'value': value.decode(encoding)}


class MetadataLimitError(ValueError):
    def __init__(self):
        super().__init__('Embedded image metadata exceeds the 8 MiB archive limit.')


def png_records(stream, warnings):
    if exact(stream, 8) != PNG_SIGNATURE:
        raise ValueError('The file does not contain a PNG image.')
    records = []
    budget = 0
    while True:
        length, kind = struct.unpack('>I4s', exact(stream, 8))
        if kind == b'IEND':
            return records
        # Critical chunks carry pixels or required image structure. fdAT also
        # carries pixels, even though it is an ancillary APNG chunk.
        if not kind[0] & 0x20 or kind == b'fdAT':
            stream.seek(length + 4, 1)
            continue
        budget += length
        if budget > MAX_METADATA_BYTES:
            raise MetadataLimitError()
        data = exact(stream, length)
        exact(stream, 4)  # CRC
        name = kind.decode('latin1')
        record = {'chunk': name, 'dataBase64': encoded(data)}
        if name in ('tEXt', 'zTXt', 'iTXt'):
            try:
                text = png_text(name, data)
                budget += len(text['value'].encode('utf-8'))
                if budget > MAX_METADATA_BYTES:
                    raise MetadataLimitError()
                record.update(text)
            except MetadataLimitError:
                raise
            except (ValueError, IndexError, zlib.error):
                warnings.append(f'Could not decode a PNG {name} chunk. Its payload was retained.')
        records.append(record)


def jpeg_records(stream):
    if exact(stream, 2) != b'\xff\xd8':
        raise ValueError('The file does not contain a JPEG image.')
    records = []
    budget = 0
    # JPEG application/comment records precede the compressed image scans.
    while exact(stream, 1) == b'\xff':
        marker = exact(stream, 1)[0]
        while marker == 0xff:
            marker = exact(stream, 1)[0]
        if marker in (0xda, 0xd9):
            return records
        length = struct.unpack('>H', exact(stream, 2))[0] - 2
        if length < 0:
            raise ValueError('Invalid JPEG metadata record length.')
        if 0xe0 <= marker <= 0xef or marker == 0xfe:
            budget += length
            if budget > MAX_METADATA_BYTES:
                raise MetadataLimitError()
            records.append({'marker': f'{marker:02X}', 'dataBase64': encoded(exact(stream, length))})
        else:
            stream.seek(length, 1)
    raise ValueError('Invalid JPEG image marker.')


def read_source_metadata(image_path):
    extension = Path(image_path).suffix.lower()
    archive = {'version': 1, 'format': extension.removeprefix('.'), 'warnings': []}
    warnings = archive['warnings']
    if extension in ('.png', '.jpg', '.jpeg'):
        with open(image_path, 'rb') as stream:
            if extension == '.png':
                archive['pngChunks'] = png_records(stream, warnings)
            else:
                archive['jpegSegments'] = jpeg_records(stream)

    if extension in ('.png', '.jpeg', '.jpg', '.arw', '.dng', '.raw', '.tif', '.tiff'):
        try:
            with pyexiv2.Image(str(image_path)) as image:
                for key, method in (
                    ('exif', image.read_exif), ('iptc', image.read_iptc), ('xmp', image.read_xmp),
                    ('rawXmp', image.read_raw_xmp), ('comment', image.read_comment), ('iccBase64', image.read_icc),
                ):
                    try:
                        value = method()
                        if value:
                            archive[key] = encoded(value) if isinstance(value, bytes) else value
                    except (RuntimeError, ValueError):
                        warnings.append(f'Could not decode {key} with Exiv2.')
        except (RuntimeError, ValueError):
            warnings.append('Exiv2 could not read this file. Embedded records were retained where available.')
    return archive


def archive_source_metadata(metadata, filename, file_id=None):
    records = {**metadata, 'filename': filename, 'fileId': file_id}
    flat = formatters.flatten_dict(records, separator='.', index_lists=True)
    packets = [('rawXmp', metadata.get('rawXmp'))]
    packets.extend((f'pngChunks.{index}', item.get('value')) for index, item in enumerate(metadata.get('pngChunks', [])))
    for prefix, packet in packets:
        flat.update({f'{prefix}.xml{field}': value for field, value in xml_fields(packet).items()})
        flat.update({f'{prefix}.json.{field}': value for field, value in json_fields(packet).items()})
    return serialize_archive(flat)


def serialize_archive(flat):
    if not flat:
        return None
    archived = json.dumps(flat, ensure_ascii=False, allow_nan=False)
    if len(archived.encode('utf-8')) > MAX_METADATA_BYTES:
        raise MetadataLimitError()
    return archived


def replace_source_archive(existing, replacement, *, original_id=None):
    """Update one file's fields without touching any other file in the flat archive."""
    flat = json.loads(existing) if existing else {}
    fields = json.loads(replacement) if replacement else {}
    if original_id is None:
        combined = {key: value for key, value in flat.items() if key.startswith('originals.')}
        combined.update(fields)
    else:
        prefix = f'originals.{original_id}.'
        combined = {key: value for key, value in flat.items() if not key.startswith(prefix)}
        combined.update({prefix + key: value for key, value in fields.items()})
    return serialize_archive(combined)


def source_archive_has_image(archive, *, original_id=None):
    flat = json.loads(archive) if archive else {}
    key = 'filename' if original_id is None else f'originals.{original_id}.filename'
    return key in flat


def archived_original_metadata(archive):
    flat = json.loads(archive) if archive else {}
    originals = {}
    for key, value in flat.items():
        if key.startswith('originals.'):
            _, original_id, field = key.split('.', 2)
            originals.setdefault(int(original_id), {})[field] = value
    return [archived_jpeg_metadata(fields) for _, fields in sorted(originals.items())]


def archived_jpeg_metadata(flat):
    """Restore the JPEG fields used by the capture time reader from flat JSON."""
    source = {key: {} for key in ('exif', 'iptc', 'xmp')}
    for key, value in flat.items():
        family, _, field = key.partition('.')
        if family in source:
            source[family][field] = value
    source['rawXmp'] = flat.get('rawXmp')
    return source


def get_metadata(image_file_path, *, source=None):
    """The established metadata projection used in generated AWIM tags."""
    if source is None:
        source = read_source_metadata(image_file_path)
    extension = Path(image_file_path).suffix.lower()
    if extension == '.png':
        text = {record['key']: record['value'] for record in source.get('pngChunks', []) if 'key' in record}
        if 'XML:com.adobe.xmp' in text:
            try:
                metadata = formatters.AdobeXML_to_dict(text['XML:com.adobe.xmp'])
                return {**metadata, 'Metadata Source': 'Adobe XML from PNG file, flattened with simplified keys.'}
            except (ValueError, TypeError, AttributeError, ExpatError):
                pass
        return {**text, 'origmeta metadata source': 'PNG text chunks, possibly from old awim tag method'}
    if extension in ('.raw', '.arw', '.jpg', '.jpeg', '.dng', '.tif', '.tiff'):
        return {**source.get('exif', {}), 'Metadata Source': 'Exif using pyexiv2 from file of type ' + extension}
    return {'Metadata Source': 'No metadata found.'}


def field_name(key):
    name = re.split(r'[.:}]', key)[-1]
    return re.sub(r'[^a-z0-9]', '', name.lower()).removeprefix('origmeta')


def xml_fields(packet):
    if not isinstance(packet, str) or not packet.lstrip('\ufeff \r\n\t').startswith('<'):
        return {}
    def walk(node, prefix):
        if isinstance(node, dict):
            for key, value in node.items():
                yield from walk(value, prefix if key == '#text' else f'{prefix}.{key}')
        elif isinstance(node, list):
            for index, value in enumerate(node):
                parent, dot, key = prefix.rpartition('.')
                yield from walk(value, f'{parent}{dot}{index}.{key}')
        elif isinstance(node, str):
            yield prefix, node

    try:
        return dict(walk(xmltodict.parse(packet, disable_entities=True), ''))
    except (ValueError, TypeError, ExpatError, RecursionError):
        return {}


def json_fields(packet):
    if not isinstance(packet, str) or not packet.lstrip().startswith(('{', '[')):
        return {}
    try:
        value = json.loads(packet, parse_constant=lambda _: None)
        return formatters.flatten_dict(value, separator='.', index_lists=True)
    except (ValueError, RecursionError):
        return {}


def timestamp(value, offset=None):
    if not isinstance(value, str):
        return None
    value = value.strip()
    if not re.match(r'^\d{4}[-:]\d{2}[-:]\d{2}[Tt ]\d{2}:\d{2}:\d{2}', value):
        return None
    value = value[:10].replace(':', '-') + value[10:]
    try:
        moment = datetime.datetime.fromisoformat(value.rstrip('Zz') + '+00:00' if value.endswith(('Z', 'z')) else value)
    except ValueError:
        return None
    if moment.tzinfo is None and isinstance(offset, str):
        try:
            zone = datetime.datetime.strptime(offset.strip(), '%z').tzinfo
            moment = moment.replace(tzinfo=zone)
        except ValueError:
            pass
    return moment


def gps_timestamp(fields):
    date = fields.get('gpsdatestamp')
    time = fields.get('gpstimestamp')
    if not date or not isinstance(time, str):
        return None
    try:
        day = datetime.date.fromisoformat(date.replace(':', '-'))
        hours, minutes, seconds = (float(Fraction(part)) for part in time.replace(',', ' ').split())
        if 0 <= hours < 24 and 0 <= minutes < 60 and 0 <= seconds < 61:
            return datetime.datetime.combine(day, datetime.time(), datetime.timezone.utc) + datetime.timedelta(
                hours=hours, minutes=minutes, seconds=seconds)
    except (AttributeError, TypeError, ValueError, ZeroDivisionError, OverflowError):
        pass
    return None


def capture_moment_from_metadata(metadata_dict, tz_default=False, *, tz_offset_hours=None, source=None):
    """Prefer explicit exposure timestamps and keep their source in the AWIM tag."""
    sources = [('EXIF', source.get('exif', {})), ('XMP', source.get('xmp', {})),
               ('IPTC', source.get('iptc', {}))] if source is not None else []
    if source is not None:
        sources.append(('XMP', xml_fields(source.get('rawXmp'))))
        text = [item for item in source.get('pngChunks', []) if 'key' in item]
        sources.extend(('PNG XMP', xml_fields(item['value'])) for item in text)
        sources.extend(('PNG JSON', json_fields(item['value'])) for item in text)
        png_fields = {item['key']: item['value'] for item in text}
        sources.append(('PNG text', png_fields))
        offsets = {key: value for key, value in png_fields.items() if field_name(key) == 'offsettimeoriginal'}
        sources.extend(('PNG text', {**offsets, item['key']: item['value']}) for item in text
                       if item['value'] != png_fields[item['key']])
    sources.append(('Image metadata', metadata_dict))

    candidates = []
    for label, fields in sources:
        simple = {field_name(key): value for key, value in fields.items()}
        offset = simple.get('offsettimeoriginal')
        if (gps := gps_timestamp(simple)) is not None:
            candidates.append((1, gps, f'{label} GPSDateStamp and GPSTimeStamp'))
        for key, value in fields.items():
            field = field_name(key)
            if field in ORIGINAL_TIME_FIELDS:
                moment = timestamp(value, offset)
                priority = 0
            elif 'photoshop' in key.lower() and field == 'datecreated':
                moment = timestamp(value)
                priority = 2
            elif field == 'datecreated' and 'timecreated' in simple:
                moment = timestamp(f"{value}T{simple['timecreated']}")
                priority = 2
            else:
                continue
            if moment is not None:
                candidates.append((priority, moment, f'{label} {key}'))

    # Rank unambiguous instants first, then prefer original capture fields
    # and embedded offsets over inferred local offsets.
    has_local_zone = tz_offset_hours is not None or bool(tz_default)
    for _, moment, label in sorted(candidates, key=lambda item: (
        item[1].tzinfo is None and not has_local_zone, item[0], item[1].tzinfo is None,
    )):
        try:
            if moment.tzinfo is None:
                if tz_offset_hours is not None:
                    offset = datetime.timedelta(hours=float(tz_offset_hours))
                    moment = moment.replace(tzinfo=datetime.timezone(offset))
                    label += ' adjusted with saved TZOffset'
                elif tz_default:
                    moment = tz_default.localize(moment)
                    label += ' adjusted with user-entered timezone'
                else:
                    return formatters.format_datetime(moment, 'to string for AWIMtag'), label + ' not adjusted for timezone, probably not UTC'
            utc = moment.astimezone(datetime.timezone.utc)
            return formatters.format_datetime(utc, 'to string for AWIMtag'), label
        except (OverflowError, ValueError):
            continue
    return False, False
