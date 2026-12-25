const { randomUUID } = require('node:crypto');
const { parts, newKey, hash } = require('./image-parts');
const MAX = 10 * 1024 * 1024;
const types = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const purposes = ['licenseImage','alumniProof','logo','cover','post','banner','test'];
const privateKinds = ['licenseImage','alumniProof'];
let bucket, expiresAt = 0;
async function getBucket() {
  if (Date.now() < expiresAt) return bucket;
  const sdk = require('pg-storage-sdk');
  const config = { env: process.env.TCB_ENV || process.env.SCF_NAMESPACE, access: 'public' };
  // Exchange the function's temporary role credentials for a storage bearer token.
  const auth = require('@cloudbase/node-sdk').init({ env: config.env }).auth();
  const grant = await auth.getClientCredential();
  const accessKey = typeof grant === 'string' ? grant : grant?.access_token;
  if (!accessKey) throw { code: 'NO_STORAGE_GRANT' };
  bucket = sdk.init({ ...config, accessKey }).storage.from('alumni-images');
  expiresAt = Date.now() + Math.min(240, Math.max(0, (grant.expires_in || 60) - 30)) * 1000;
  return bucket;
}

function matches(bytes, ext) {
  if (ext === 'jpg') return bytes.subarray(0,3).toString('hex') === 'ffd8ff' && bytes.subarray(-2).toString('hex') === 'ffd9';
  if (ext === 'png') return bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a' && bytes.subarray(-8).toString('hex') === '49454e44ae426082';
  return bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP' && bytes.toString('ascii',12,15) === 'VP8';
}

module.exports = function storage({ db, key, records, find, readId, requireAdmin, InputError, readAvatar, store = getBucket }) {
  function check(ok, message) { if (!ok) throw new InputError(message); }
  async function result(operation, task) {
    try {
      const { data, error } = await task();
      if (error || !data) throw error || new Error('empty');
      return data;
    } catch (e) {
      const code = String(e?.code || e?.statusCode || e?.name || 'error').replace(/[^A-Za-z0-9_-]/g,'').slice(0,45);
      console.error('storage', operation, code);
      throw new InputError('图片服务暂不可用（' + operation + ' ' + code + '）');
    }
  }
  async function owned(id, user, purpose) {
    const row = await find(readId(id), 'imageUpload');
    check(row && row.stage !== 'discarded' && row.owner === user && row.purpose === purpose, '图片不属于当前账号或用途不符');
    check(Date.now() - row.createdAt < 2 * 3600000, '上传已过期，请重新选择图片');
    return row;
  }
  const chunks = parts({ records, find, readId, InputError, db });
  const cleanup = require('./image-cleanup')({db,records,key,readId,InputError,chunks,store,result});
  const actions = {
    discardImages: cleanup.discard,
    imagePart: chunks.append,
    async prepareImage({ purpose, size, extension }, user) {
      check(purposes.includes(purpose) && Object.hasOwn(types, extension), '请选择 JPG、PNG 或 WebP 图片');
      check(Number.isSafeInteger(size) && size > 0 && size <= MAX, '每张图片不能超过 10 MB');
      if (purpose === 'banner' || purpose === 'test') await requireAdmin(user);
      const count = await records.where({ recordType: 'imageUpload', owner: user, createdAt: db.command.gt(Date.now() - 3600000) }).count();
      check(count.total < 100, '上传过于频繁，请稍后再试');
      const id = randomUUID().replace(/-/g, '');
      const path = purpose + '/' + id + '.' + extension;
      const signed = await result('申请', async () => (await store()).createSignedUploadUrl(path, { upsert: false }));
      const url = new URL(signed.fullSignedURL);
      url.pathname = '/v1/storages/object/upload/sign/alumni-images/' + path;
      if (!url.searchParams.has('token') && signed.token) url.searchParams.set('token', signed.token);
      check(url.protocol === 'https:' && url.searchParams.get('token'), '上传授权无效');
      const secret = newKey();
      await chunks.expire().catch(() => console.warn('image part cleanup deferred'));
      await records.add({ data: { _id: id, partHash: hash(secret), recordType: 'imageUpload', owner: user, purpose, path, size,
        extension, createdAt: Date.now(), ready: false, stage: 'temporary', gcAt: Date.now() + 3 * 3600000 } });
      check(url.hostname === (process.env.TCB_ENV || process.env.SCF_NAMESPACE) + '.api.tcloudbasegateway.com', '上传域名不匹配');
      return { id, secret, url: url.toString(), publishableKey: process.env.IMAGE_PUBLISHABLE_KEY, contentType: types[extension] };
    },
    async finishImage({ id, purpose, secret }, user) {
      const row = await owned(id, user, purpose);
      if (row.ready) return { uploadId: id };
      if (secret) {
        const bytes = await chunks.assemble(row, secret);
        check(matches(bytes,row.extension), '图片文件不完整或格式不符，请重新选择');
        await result('合并', async () => (await store()).upload(row.path,bytes,{contentType:types[row.extension]}));
        await chunks.clean(id).catch(() => console.warn('image part cleanup deferred'));
      }
      const info = await result('元数据', async () => (await store()).info(row.path));
      check(Number(info.size) === row.size && info.contentType === types[row.extension], '上传图片大小或格式不符，请重新选择');
      const signed = await result('校验', async () => (await store()).createSignedUrl(row.path, 60));
      const bytes = await result('读取', async () => {
        const response = await fetch(signed.fullSignedURL, { signal: AbortSignal.timeout(12000) });
        if (!response.ok) throw { code: response.status };
        return { data: Buffer.from(await response.arrayBuffer()) };
      });
      if (bytes.length !== row.size || !matches(bytes,row.extension)) {
        await (await store()).remove([row.path]);
        throw new InputError('图片文件不完整或格式不符，请重新选择');
      }
      await records.where({ _id: id, recordType: 'imageUpload', owner: user }).update({ data: { ready: true } });
      return { uploadId: id };
    },
    async clearImageTest({ id }, user) {
      await requireAdmin(user);
      const row = await owned(id,user,'test');
      await result('清理', async () => (await store()).remove([row.path]));
      await records.where({ _id:id, recordType:'imageUpload', purpose:'test', owner:user }).remove();
      return { cleared:true };
    },
  };
  async function image(input, purpose, user, label, destination) {
    if (typeof input === 'string' || !input?.uploadId) return readAvatar(input, label);
    const row = await owned(input.uploadId, user, purpose);
    check(row.ready && purpose !== 'test', '请等待图片上传完成');
    await cleanup.reserve(row, destination);
    return { id: row._id, storagePath: row.path, extension: row.extension };
  }
  // Only sign fields selected by the business action after its access checks.
  async function present(data, action) {
    const refs = [];
    function visit(value) {
      if (!value || typeof value !== 'object') return;
      if (typeof value.storagePath === 'string') {
        const kind = value.storagePath.split('/')[0];
        check(purposes.includes(kind) && kind !== 'test' && /^[0-9a-f]{32}$/.test(value.id) &&
          Object.hasOwn(types,value.extension) && value.storagePath === kind + '/' + value.id + '.' + value.extension &&
          (!privateKinds.includes(kind) || action === 'readCompanyEvidence'), '无法读取图片');
        refs.push(value);
        return;
      }
      for (const child of Object.values(value)) visit(child);
    }
    visit(data);
    if (!refs.length) return data;
    const paths = [...new Set(refs.map(ref => ref.storagePath))];
    const signed = await result('预览', async () => (await store()).createSignedUrls(paths, action === 'readCompanyEvidence' ? 300 : 1800));
    const urls = new Map(signed.map(x => [x.path, x.fullSignedURL]));
    for (const ref of new Set(refs)) {
      ref.url = urls.get(ref.storagePath);
      delete ref.storagePath;
    }
    return data;
  }
  return { actions, image, present, sweep:cleanup.sweep };
};
