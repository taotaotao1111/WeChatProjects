const avatarPaths = new Map();

export async function encodeAvatar(filePath, maxDimension = 256, label = '头像') {
  const { width, height } = await wx.getImageInfo({ src: filePath });
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  const { tempFilePath } = await wx.compressImage({
    src: filePath,
    quality: 75,
    compressedWidth: Math.max(1, Math.round(width * scale)),
    compressedHeight: Math.max(1, Math.round(height * scale)),
  });
  const files = wx.getFileSystemManager();
  if (files.statSync(tempFilePath).size > 131072) throw new Error(label + '太大，请换一张图片');
  return files.readFileSync(tempFilePath, 'base64');
}

export function avatarPath(avatar) {
  if (/^[a-f0-9]{32}$/.test(avatar?.id) && /^https:\/\//.test(avatar.url)) return avatar.url;
  if (!avatar || !/^[a-f0-9]{32}$/.test(avatar.id) || !['jpg', 'png'].includes(avatar.extension) || typeof avatar.data !== 'string') return '';
  if (avatarPaths.has(avatar.id)) return avatarPaths.get(avatar.id);
  const path = `${wx.env.USER_DATA_PATH}/alumni-avatar-${avatar.id}.${avatar.extension}`;
  const files = wx.getFileSystemManager();
  try {
    try { files.accessSync(path); } catch { files.writeFileSync(path, avatar.data, 'base64'); }
    avatarPaths.set(avatar.id, path);
    // Keep recent files for other visible people as well as the current account.
    const recent = (wx.getStorageSync('wulihulian:avatar-files') || []).filter((item) => item !== path);
    recent.push(path);
    const removed = recent.splice(0, Math.max(0, recent.length - 100));
    wx.setStorageSync('wulihulian:avatar-files', recent);
    removed.forEach((filePath) => {
      if (typeof filePath === 'string' && filePath.startsWith(`${wx.env.USER_DATA_PATH}/alumni-avatar-`) && ![...avatarPaths.values()].includes(filePath)) files.unlink({ filePath });
    });
    return path;
  } catch {
    return `data:image/${avatar.extension === 'jpg' ? 'jpeg' : 'png'};base64,${avatar.data}`;
  }
}
