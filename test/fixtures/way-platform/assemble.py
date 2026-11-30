import sys, os, re, glob
FID = {'EF_ICC':0x0002,'EF_IC':0x0005,'EF_APPLICATION_IDENTIFICATION':0x0501,'EF_EVENTS_DATA':0x0502,'EF_FAULTS_DATA':0x0503,'EF_DRIVER_ACTIVITY_DATA':0x0504,'EF_VEHICLES_USED':0x0505,'EF_PLACES':0x0506,'EF_CURRENT_USAGE':0x0507,'EF_CONTROL_ACTIVITY_DATA':0x0508,'EF_CARD_DOWNLOAD_DRIVER':0x050E,'EF_IDENTIFICATION':0x0520,'EF_DRIVING_LICENCE_INFO':0x0521,'EF_SPECIFIC_CONDITIONS':0x0522,'EF_VEHICLE_UNITS_USED':0x0523,'EF_GNSS_PLACES':0x0524,'EF_APPLICATION_IDENTIFICATION_V2':0x0525,'EF_PLACES_AUTHENTICATION':0x0526,'EF_GNSS_PLACES_AUTHENTICATION':0x0527,'EF_BORDER_CROSSINGS':0x0528,'EF_LOAD_UNLOAD_OPERATIONS':0x0529,'EF_LOAD_TYPE_ENTRIES':0x0530,'EF_CARD_CERTIFICATE':0xC100,'EF_CARD_MA_CERTIFICATE':0xC100,'EF_CARD_SIGN_CERTIFICATE':0xC101,'EF_CA_CERTIFICATE':0xC108,'EF_LINK_CERTIFICATE':0xC109}
def unhex(path):
    out = bytearray()
    for line in open(path):
        m = re.match(r'^[0-9a-f]{8}\s+(.*?)\s*\|', line)
        if m: out += bytes.fromhex(m.group(1).replace(' ', ''))
    return bytes(out)
src, dst = sys.argv[1], sys.argv[2]
buf = bytearray()
for p in sorted(glob.glob(os.path.join(src, '*.hexdump'))):
    m = re.match(r'\d+-(EF_[A-Z0-9_]+)-GENERATION_([12])-(DATA|SIGNATURE)\.hexdump', os.path.basename(p))
    if not m: print('skip', p); continue
    name, gen, kind = m.groups()
    t = (0 if gen == '1' else 2) + (1 if kind == 'SIGNATURE' else 0)
    data = unhex(p)
    buf += FID[name].to_bytes(2, 'big') + bytes([t]) + len(data).to_bytes(2, 'big') + data
open(dst, 'wb').write(buf)
print(dst, len(buf))
