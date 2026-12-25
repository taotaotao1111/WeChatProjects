import { imageCall } from './data';

import { imageBytes, checkImageSize } from './image-compression';

export async function uploadImage(page, source, purpose, hooks = {}) {
  const local = typeof source === 'string';
  const key = local && purpose + ':' + source;
  const previous = key && page.imageUploads?.get(key);
  if (previous && Date.now() - previous.time < 3600000) return previous.ref;
  const data = await imageBytes(page, source, purpose);
  const bytes = new Uint8Array(data);
  const extension = bytes[0] === 255 && bytes[1] === 216 ? 'jpg' :
    bytes[0] === 137 && bytes[1] === 80 ? 'png' :
    String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP' ? 'webp' : '';
  if (!extension) throw new Error('请选择 JPG、PNG 或 WebP 图片');
  if (hooks.cancelled) return;
  hooks.stage?.('准备中', 1, 10);
  const ticket = await imageCall('prepareImage', { purpose, extension, size: data.byteLength });
  hooks.id = ticket.id;
  if (hooks.cancelled) return;
  hooks.stage?.('上传中', 2, 15);
  hooks.startTransfer?.(data.byteLength);
  const response = await new Promise((resolve, reject) => {
    hooks.task = wx.request({
      url: ticket.url, method: 'PUT', header: { 'content-type': ticket.contentType, Authorization: 'Bearer ' + ticket.publishableKey },
      data, timeout: 90000, success: resolve,
      fail: (err) => /domain list/i.test(err.errMsg) ? resolve(null) :
        reject(new Error('图片上传中断，请检查网络后重试')),
    });
  });
  hooks.stopTransfer?.();
  hooks.task = null;
  if (hooks.cancelled) return;
  if (!response) await sendParts(page, ticket, data, hooks);
  else if (response.statusCode < 200 || response.statusCode >= 300) throw new Error('图片上传失败，请重试（' + response.statusCode + '）');
  if (hooks.cancelled) return;
  hooks.stage?.('校验中', 3, 90);
  const ref = await imageCall('finishImage', { id: ticket.id, purpose, ...(!response ? {secret:ticket.secret} : {}) });
  if (key) {
    if (!page.imageUploads) page.imageUploads = new Map();
    page.imageUploads.set(key, { time: Date.now(), ref });
  }
  return ref;
}

async function sendParts(page, {id,secret}, data, hooks) {
  const size = 64 * 1024;
  const count = Math.ceil(data.byteLength / size);
  let next = 0, sent = 0, failed;
  const label = page.data?.uploadStatus || '上传图片';
  async function worker() {
    while (!hooks.cancelled && !failed && next < count) {
      const index = next++;
      const part = { id, secret, index, data: wx.arrayBufferToBase64(data.slice(index * size, (index + 1) * size)) };
      try {
        try { await imageCall('imagePart', part); }
        catch { await imageCall('imagePart', part); }
        sent += Math.min(size, data.byteLength - index * size);
        const ratio = sent / data.byteLength;
        if (hooks.stage) hooks.stage('上传中', 2, 15 + Math.floor(75 * ratio));
        else page.setData({uploadStatus: label + ' · ' + Math.floor(100 * ratio) + '%'});
      } catch (e) { failed = e; }
    }
  }
  try {
    await Promise.all(Array.from({length: Math.min(4,count)},worker));
    if (failed) throw failed;
  } finally { page.setData({uploadStatus: ''}); }
}

// Keep picker errors beside the affected field, independent of form validation.
export async function chooseImages(page, field, options = {}) {
  if (page.data.busy || page.data.saving) return;
  try {
    const { tempFiles } = await wx.chooseMedia({
      count: 1, mediaType: ['image'], sizeType: ['original'], ...options,
    });
    if (page.uploadClosed || page.data.busy || page.data.saving || !tempFiles?.length) return;
    tempFiles.forEach(file => checkImageSize(file.size));
    if (page.data.imageErrors?.[field]) {
      wx.hideToast();
      page.setData({ imageErrors: { ...page.data.imageErrors, [field]: '' } });
    }
    return tempFiles.map(file => file.tempFilePath);
  } catch (error) {
    if (error.errMsg?.includes('cancel')) return;
    const message = error.message || '无法读取所选图片，请重新选择';
    page.setData({ imageErrors: { ...page.data.imageErrors, [field]: message } });
    wx.showToast({ title: message, icon: 'none', duration: 2500 });
  }
}
