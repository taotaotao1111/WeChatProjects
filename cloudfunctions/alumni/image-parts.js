// Compatibility path for WeChat clients with a stale request-domain list.
// The bearer capability can only append fixed-length parts to its own pending
// ticket. It cannot read, finalize or publish an image. Never persist the key.
const { randomBytes, createHash, createCipheriv, createDecipheriv } = require('node:crypto');
const PART = 64 * 1024;
const hash = s => createHash('sha256').update(s).digest('hex');
const newKey = () => randomBytes(32).toString('hex');

function parts({ records, find, readId, InputError, db }) {
  function validate(row, secret) {
    if (!row || row.stage === 'discarded' || row.ready || Date.now() - row.createdAt >= 7200000 ||
        typeof secret !== 'string' || hash(secret) !== row.partHash) throw new InputError('图片上传已失效，请重试');
  }
  async function append({ id, index, secret, data }) {
    const row = await find(readId(id), 'imageUpload');
    validate(row, secret);
    const bytes = typeof data === 'string' && Buffer.from(data,'base64');
    if (!Number.isInteger(index) || index < 0 || !bytes?.length ||
        bytes.length !== Math.min(PART, row.size - index * PART)) throw new InputError('图片分片大小错误');
    const _id = hash(id + ':' + index).slice(0,32);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(secret,'hex'), iv);
    cipher.setAAD(Buffer.from(_id));
    const encrypted = Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
    try {
      await records.add({data:{_id,recordType:'imagePart',ticket:id,index,createdAt:row.createdAt,body:encrypted.toString('base64')}});
    } catch (err) {
      if (!(await find(_id,'imagePart'))) throw err;
    }
    return { index };
  }
  const clean = id => records.where({recordType:'imagePart',ticket:id}).remove();
  async function assemble(row, secret) {
    validate(row,secret);
    const count = Math.ceil(row.size / PART);
    const result = Buffer.alloc(row.size);
    for (let offset=0; offset<count; offset+=10) {
      const indices = Array.from({length:Math.min(10,count-offset)},(_,i)=>offset+i);
      const {data} = await records.where({recordType:'imagePart',ticket:row._id,index:db.command.in(indices)}).limit(10).get();
      if (data.length !== indices.length) throw new InputError('图片上传不完整，请重试');
      for (const part of data) {
        const buf = Buffer.from(part.body,'base64');
        const decipher = createDecipheriv('aes-256-gcm',Buffer.from(secret,'hex'),buf.subarray(0,12));
        decipher.setAAD(Buffer.from(hash(row._id + ':' + part.index).slice(0,32)));
        decipher.setAuthTag(buf.subarray(-16));
        Buffer.concat([decipher.update(buf.subarray(12,-16)),decipher.final()]).copy(result,part.index * PART);
      }
    }
    return result;
  }
  async function expire() {
    const {data} = await records.where({recordType:'imagePart',createdAt:db.command.lt(Date.now()-7200000)})
      .field({ticket:true}).limit(1).get();
    if (data[0]?.ticket) await clean(data[0].ticket);
  }
  return { append, assemble, clean, expire };
}
module.exports = { parts, newKey, hash };
