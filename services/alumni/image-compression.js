const MB = 1024 * 1024;
export const maxImageBytes = 30 * MB;
const threshold = 5 * MB;

export function checkImageSize(size) {
  if (size > maxImageBytes) throw new Error('单张图片不能超过 30 MB，请重新选择');
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('图片为空，请重新选择');
}

function policy(purpose) {
  // Each pass starts from the original. Keep small print legible on documents.
  if (purpose === 'licenseImage' || purpose === 'alumniProof') {
    return { target: 5 * MB, passes: [[4096, 95], [4096, 91], [3584, 90], [3072, 88]] };
  }
  if (purpose === 'logo') return { target: 500 * 1024, passes: [[1200, 92], [960, 88], [720, 85], [512, 85], [350, 85]] };
  return { target: 2 * MB, passes: [[2560, 90], [2280, 86], [1920, 83]] };
}

function dimensions(width, height, edge) {
  const scale = Math.min(1, edge / Math.max(width, height));
  return [width, height].map(n => Math.max(1, Math.round(n * scale)));
}

// Some platforms leave PNG/WebP unchanged with compressImage.
async function draw(src, width, height, quality, keepAlpha) {
  const canvas = wx.createOffscreenCanvas({ type: '2d', width, height });
  try {
    const image = canvas.createImage();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = src;
    });
    const ctx = canvas.getContext('2d');
    if (!keepAlpha) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(image, 0, 0, width, height);
    const url = canvas.toDataURL(keepAlpha ? 'image/png' : 'image/jpeg', quality / 100);
    return wx.base64ToArrayBuffer(url.split(',')[1]);
  } finally {
    canvas.width = canvas.height = 1;
  }
}

async function compress(fs, src, purpose, originalSize) {
  const { width, height, type } = await wx.getImageInfo({ src });
  const { target, passes } = policy(purpose);
  const keepAlpha = purpose === 'logo' && ['png', 'webp'].includes(type);
  let best;
  let useCanvas = keepAlpha || type === 'png' || type === 'webp';
  for (const [edge, quality] of passes) {
    const [w, h] = dimensions(width, height, edge);
    let data;
    if (!useCanvas) {
      try {
        const { tempFilePath } = await wx.compressImage({ src, quality, compressedWidth: w, compressedHeight: h });
        const size = fs.statSync(tempFilePath).size;
        if (size > 0 && size < originalSize && size <= 10 * MB) data = fs.readFileSync(tempFilePath);
        else useCanvas = true;
      } catch { useCanvas = true; }
    }
    if (useCanvas) {
      try { data = await draw(src, w, h, quality, keepAlpha); }
      catch { useCanvas = false; continue; }
    }
    if (data?.byteLength && data.byteLength < originalSize && (!best || data.byteLength < best.byteLength)) best = data;
    if (best && best.byteLength <= target) return best;
  }
  // Prefer a larger readable document to further destructive downsampling.
  if (best && best.byteLength <= 10 * MB) return best;
  throw new Error('图片压缩失败，请换一张清晰的 JPG 或 PNG 图片');
}

export async function imageBytes(page, source, purpose) {
  const fs = wx.getFileSystemManager();
  const local = typeof source === 'string';
  const size = local ? fs.statSync(source).size : source.byteLength;
  checkImageSize(size);
  if (size <= threshold) return local ? fs.readFileSync(source) : source;
  const previous = page.data?.uploadStatus || '';
  const src = local ? source : wx.env.USER_DATA_PATH + '/import-logo-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.img';
  page.setData({ uploadStatus: previous.replace('上传图片', '压缩图片') || '正在压缩图片' });
  try {
    if (!local) fs.writeFileSync(src, source);
    return await compress(fs, src, purpose, size);
  } catch (error) {
    throw new Error(error.message || '图片处理失败，请重新选择');
  } finally {
    if (!local) fs.unlink({ filePath: src });
    page.setData({ uploadStatus: previous });
  }
}
