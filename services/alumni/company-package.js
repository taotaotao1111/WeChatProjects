function decode(buffer) {
  const bytes = new Uint8Array(buffer);
  let escaped = '';
  for (const byte of bytes) escaped += '%' + byte.toString(16).padStart(2, '0');
  return decodeURIComponent(escaped).replace(/^\uFEFF/, '');
}

// Read the directory first. Never extract arbitrary archive paths to the device.
export function zipPaths(buffer) {
  const view = new DataView(buffer);
  let end = view.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0 || view.getUint16(end + 10, true) > 100) throw new Error('压缩包无效或文件过多');
  const paths = [];
  let offset = view.getUint32(end + 16, true);
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) throw new Error('压缩包目录无效');
    const len = view.getUint16(offset + 28, true);
    const path = decode(buffer.slice(offset + 46, offset + 46 + len));
    if (path.startsWith('/') || path.includes('..') || path.includes('\\') || paths.some(x => x.path === path)) throw new Error('文件路径异常');
    paths.push({ path, size: view.getUint32(offset + 24, true) });
    offset += 46 + len + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
  }
  return paths;
}

export async function readPackage(file) {
  const fs = wx.getFileSystemManager();
  const zip = /\.zip$/i.test(file.name);
  if (file.size > (zip ? 32 * 1024 * 1024 : 41 * 1024 * 1024)) throw new Error('文件过大');
  if (!zip) return JSON.parse(fs.readFileSync(file.path, 'utf8').replace(/^\uFEFF/, ''));
  const paths = zipPaths(fs.readFileSync(file.path));
  const manifests = paths.filter(x => /(^|\/)data\/company\.json$/.test(x.path));
  if (manifests.length !== 1) throw new Error('每个 ZIP 需包含一份 data/company.json');
  const read = async (path, max) => {
    const entry = paths.find(x => x.path === path);
    if (!entry || !entry.size || entry.size > max) throw new Error('文件缺失或过大 ' + path);
    const { entries } = await new Promise((resolve, reject) => fs.readZipEntry({
      filePath: file.path, entries: [{ path }], success: resolve, fail: reject,
    }));
    const data = entries[path]?.data;
    if (data?.byteLength !== entry.size) throw new Error('无法解压 ' + path);
    return data;
  };
  const path = manifests[0].path;
  const pkg = JSON.parse(decode(await read(path, 100000)));
  const logo = pkg.company?.logo?.file;
  if (logo) pkg.logo = await read(path.slice(0, -'data/company.json'.length) + logo, 30 * 1024 * 1024);
  return pkg;
}
