# Rebuilds vehicle unit download files from the way-platform/tachograph-go record testdata
# (internal/vu/testdata/records/00N-anonymized/): every NNN-<TYPE>.hexdump holds the data of one transfer
# (without its 0x76 <TREP> header), so the header is prepended again here.
#
#   python3 assemble_vu.py <records/00N-anonymized> <out/vu.ddd>
import sys, os, re, glob

TREP = {
    'OVERVIEW_GEN1': 0x01, 'ACTIVITIES_GEN1': 0x02, 'EVENTS_AND_FAULTS_GEN1': 0x03,
    'DETAILED_SPEED_GEN1': 0x04, 'TECHNICAL_DATA_GEN1': 0x05,
    'OVERVIEW_GEN2': 0x21, 'ACTIVITIES_GEN2': 0x22, 'EVENTS_AND_FAULTS_GEN2': 0x23,
    'DETAILED_SPEED_GEN2': 0x24, 'TECHNICAL_DATA_GEN2': 0x25,
    'OVERVIEW_GEN2_V2': 0x31, 'ACTIVITIES_GEN2_V2': 0x32, 'EVENTS_AND_FAULTS_GEN2_V2': 0x33,
    'DETAILED_SPEED_GEN2_V2': 0x34, 'TECHNICAL_DATA_GEN2_V2': 0x35,
}

def unhex(path):
    out = bytearray()
    for line in open(path):
        m = re.match(r'^[0-9a-f]{8}\s+(.*?)\s*\|', line)
        if m: out += bytes.fromhex(m.group(1).replace(' ', ''))
    return bytes(out)

src, dst = sys.argv[1], sys.argv[2]
buf = bytearray()
for p in sorted(glob.glob(os.path.join(src, '*.hexdump'))):
    m = re.match(r'\d+-([A-Z0-9_]+)\.hexdump', os.path.basename(p))
    if not m or m.group(1) not in TREP: print('skip', p); continue
    trep = TREP[m.group(1)]
    # The gen2 v2 download keeps the plain gen2 name for detailed speed; the directory's other files say v2.
    if m.group(1) == 'DETAILED_SPEED_GEN2' and any('_GEN2_V2.hexdump' in q for q in os.listdir(src)):
        trep = 0x34
    buf += bytes([0x76, trep]) + unhex(p)
open(dst, 'wb').write(buf)
print(dst, len(buf))
