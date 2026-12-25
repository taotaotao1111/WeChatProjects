// Only tickets created with the lifecycle marker are eligible. A form reserves
// its destination before writing so a late unload cannot delete its images.
module.exports = function cleanup({ records, db, key, readId, InputError, chunks, store, result }) {
  const type = 'imageUpload';
  const validPath = row => /^[a-f0-9]{32}$/.test(row._id) &&
    /^(licenseImage|alumniProof|logo|cover|post|banner|test)$/.test(row.purpose) &&
    /^(png|jpg|webp)$/.test(row.extension) &&
    row.path === row.purpose + '/' + row._id + '.' + row.extension;

  async function reserve(row, destination) {
    if (!row.stage) return; // legacy tickets are never swept
    const target = readId(destination);
    if (row.stage === 'reserved' && row.target === target) return;
    if (row.stage !== 'temporary') throw new InputError('上传状态已变化，请重新选择图片');
    const { stats } = await records.where({ recordType:type, _id:row._id, owner:row.owner, stage:'temporary', ready:true })
      .update({data:{stage:'reserved',target}});
    if (!stats.updated) {
      const { total } = await records.where({recordType:type,_id:row._id,stage:'reserved',target}).count();
      if (!total) throw new InputError('上传已取消，请重新选择图片');
    }
  }

  async function removeFiles(rows) {
    if (!rows.length) return;
    await result('清理', async () => (await store()).remove(rows.map(row => row.path)));
    await Promise.all(rows.map(row => chunks.clean(row._id)));
  }

  async function discard({ids}, user) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 9) throw new InputError('图片编号无效');
    const filter = {recordType:type,owner:user,stage:'temporary',_id:db.command.in(ids.map(readId))};
    await records.where(filter).update({data:{stage:'discarded'}});
    // Re-read after the conditional update. A concurrent reservation wins safely.
    const { data } = await records.where({...filter,stage:'discarded'}).limit(9).get();
    const rows = data.filter(validPath);
    await removeFiles(rows);
    // Keep tombstones until the signed upload URL expires in case a PUT is still in flight.
    return { discarded:rows.length };
  }

  async function sweep() {
    const {data} = await records.where({recordType:type,gcAt:db.command.lt(Date.now()),
      stage:db.command.in(['temporary','reserved','discarded'])}).orderBy('gcAt','asc').limit(24).get();
    const rows = data.filter(validPath);
    if (!rows.length) return {removed:0,retained:0};
    const targets = [...new Set(rows.filter(r => r.stage === 'reserved').map(r => readId(r.target)))];
    const saved = new Map();
    if (targets.length) {
      const { data: docs } = await records.where({_id:db.command.in(targets)}).limit(targets.length)
        .field({_id:true,licenseImage:true,alumniProof:true,logoImage:true,coverImage:true,images:true,items:true}).get();
      for (const doc of docs) saved.set(doc._id,doc);
    }
    function used(row) {
      if (row.stage !== 'reserved') return false;
      const doc = saved.get(row.target);
      if (!doc) return false;
      if (row.purpose === 'banner') return doc.items?.some(x => x.imageId === key('placementImage',row._id));
      return [doc.licenseImage,doc.alumniProof,doc.logoImage,doc.coverImage,...(doc.images || [])]
        .some(ref => ref?.id === row._id || ref?.storagePath === row.path);
    }
    const kept = rows.filter(used);
    const unused = rows.filter(r => !kept.includes(r));
    if (kept.length) await records.where({recordType:type,_id:db.command.in(kept.map(r=>r._id))})
      .update({data:{stage:'attached'}});
    await removeFiles(unused);
    const banners = unused.filter(r => r.purpose === 'banner');
    if (banners.length) await records.where({recordType:'placementImage',
      _id:db.command.in(banners.map(r=>key('placementImage',r._id)))}).remove();
    if (unused.length) await records.where({recordType:type,_id:db.command.in(unused.map(r=>r._id))}).remove();
    return {removed:unused.length,retained:kept.length};
  }
  return {reserve,discard,sweep};
};
