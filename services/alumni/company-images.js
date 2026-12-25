// Keep the two base64 fields below 90 KB together, leaving room for form data and login.
export async function encodeCompanyImages(paths) {
  const files = wx.getFileSystemManager();
  const images = [];
  for (const [field, src] of Object.entries(paths)) {
    const { width, height } = await wx.getImageInfo({ src });
    images.push({ field, src, width, height, step: 0 });
  }
  const levels = [[1280, 78], [1152, 64], [1024, 54], [896, 48], [768, 44]];
  async function compress(image) {
    const [edge, quality] = levels[image.step++];
    const scale = Math.min(1, (image.field === 'logo' ? 256 : edge) / Math.max(image.width, image.height));
    const { tempFilePath } = await wx.compressImage({
      src: image.src, quality,
      compressedWidth: Math.max(1, Math.round(image.width * scale)),
      compressedHeight: Math.max(1, Math.round(image.height * scale)),
    });
    const size = files.statSync(tempFilePath).size;
    if (!size) throw new Error('图片读取失败，请重新选择');
    if (!image.path || size < image.size) {
      image.path = tempFilePath;
      image.size = size;
    }
  }
  for (const image of images) await compress(image);
  while (images.reduce((sum, image) => sum + 4 * Math.ceil(image.size / 3), 0) > 90000) {
    const next = images.filter(image => image.step < levels.length).sort((a, b) => b.size - a.size)[0];
    if (!next) throw new Error('图片压缩后仍过大，请裁掉多余背景或换用较小的 JPG 图片');
    await compress(next);
  }
  return Object.fromEntries(images.map(image => [image.field, files.readFileSync(image.path, 'base64')]));
}
