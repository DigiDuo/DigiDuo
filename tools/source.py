"""Package the builder and its corresponding firmware source reproducibly."""
import sys
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root = Path(sys.argv[1])
index = Path('tools/vendor-files.txt')
if not index.exists():
    raise RuntimeError('Use the staged release source, including tools/vendor-files.txt')
files = {name: Path(name) for name in sys.argv[2:]}
for name in index.read_text().splitlines():
    if Path(name).is_absolute() or '..' in Path(name).parts:
        raise ValueError('Unsafe source path')
    files['vendor/' + name] = root / name
with ZipFile('.work/source.zip', 'w') as archive:
    for name, path in sorted(files.items()):
        entry = ZipInfo(name)
        entry.create_system = 0
        entry.external_attr = 32
        archive.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED)
