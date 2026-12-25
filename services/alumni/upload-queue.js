import { imageCall } from './data';
import { uploadImage } from './image-upload';

let sequence = 0;
function discard(ids) {
  // An expired ticket is swept by the server if the client is offline.
  if (ids.length) return imageCall('discardImages', { ids }).catch(() => null);
}

function render(page) {
  if (page.uploadClosed) return;
  const jobs = page.uploadJobs;
  const uploadStates = {}, postUploads = [];
  let ready = 0, failed = 0;
  for (const { key, field, state, label, step, percent = 0 } of jobs) {
    const item = { key, state, label, step: step || 0, percent,
      rightAngle: Math.min(180, percent * 3.6), leftAngle: Math.max(0, percent * 3.6 - 180) };
    if (field === 'post') postUploads.push(item);
    else uploadStates[field] = item;
    if (state === 'ready') ready++;
    if (state === 'failed') failed++;
  }
  const uploadStatus = failed ? failed + ' 张上传失败，请重试或换图' :
    ready < jobs.length ? '图片已上传 ' + ready + '/' + jobs.length : '';
  page.setData({ uploadStates, postUploads, uploadStatus });
}

async function run(page, job) {
  job.started = Date.now();
  job.state = 'running';
  job.stage = (label, step, percent = job.percent) => {
    if (job.cancelled) return;
    Object.assign(job, { label, step, percent: Math.max(job.percent || 0, percent) });
    render(page);
  };
  // Direct PUT has no byte callbacks. Estimate only the transfer portion,
  // reserving 90% for a confirmed upload and 100% for server verification.
  let timer;
  job.stopTransfer = () => clearTimeout(timer);
  job.startTransfer = bytes => {
    const start = Date.now();
    const duration = 700 + bytes / 1024;
    function tick() {
      if (job.cancelled || job.state !== 'running' || job.step !== 2) return;
      const fraction = 1 - Math.exp(-(Date.now() - start) / duration);
      const percent = 15 + Math.floor(74 * fraction);
      if (percent > job.percent) job.stage('上传中', 2, percent);
      if (percent < 88) timer = setTimeout(tick, 120);
    }
    timer = setTimeout(tick, 120);
  };
  job.stage('准备中', 1, 0);
  // Isolate compression and fallback progress from other images and form data.
  const status = { data: {}, setData({ uploadStatus }) {
    if (uploadStatus) job.stage(uploadStatus, job.step);
  } };
  try {
    job.ref = await uploadImage(status, job.source, job.field, job);
    if (!job.cancelled) Object.assign(job, { state: 'ready', label: '已上传', step: 3, percent: 100 });
  } catch (error) {
    if (!job.cancelled) Object.assign(job, { state: 'failed', label: error.message || '上传失败' });
  } finally {
    job.stopTransfer();
    job.task = null;
    if ((job.cancelled || job.state === 'failed') && job.id) {
      discard([job.id]);
      job.id = '';
    }
    if (!job.cancelled) render(page);
  }
}

// Serialize decoding and PUTs so nine large photos never occupy memory together.
function drain(page) {
  if (!page.uploadWorker) {
    page.uploadWorker = (async () => {
      let job;
      while ((job = page.uploadJobs.find(item => item.state === 'queued'))) await run(page, job);
      page.uploadWorker = null;
    })();
  }
  return page.uploadWorker;
}

function remove(page, jobs, preserve = false) {
  const ids = [];
  for (const job of jobs) {
    job.cancelled = true;
    job.stopTransfer?.();
    job.task?.abort?.();
    if (!preserve && job.id) ids.push(job.id);
    job.id = '';
  }
  page.uploadJobs = (page.uploadJobs || []).filter(job => !job.cancelled);
  return discard(ids);
}

export function clearUploads(page, committed = false) {
  const result = remove(page, page.uploadJobs || [], committed);
  render(page);
  return result;
}

export function enqueue(page, field, paths) {
  if (page.uploadClosed) return;
  if (!page.uploadJobs) page.uploadJobs = [];
  if (field !== 'post') remove(page, page.uploadJobs.filter(job => job.field === field));
  for (const source of paths) {
    page.uploadJobs.push({ key: ++sequence, field, source, state: 'queued', label: '等待上传' });
  }
  render(page);
  return drain(page);
}

export function removeUpload(page, index) {
  const job = page.uploadJobs?.[index];
  if (job) {
    remove(page, [job]);
    render(page);
  }
}

export function readyImages(page, list = false) {
  const refs = list ? [] : {};
  for (const job of page.uploadJobs || []) {
    if (job.state === 'ready' && Date.now() - job.started >= 115 * 60000) {
      Object.assign(job, { state: 'failed', label: '上传已过期' });
      render(page);
    }
    if (job.state !== 'ready') throw new Error(page.data.uploadStatus);
    if (list) refs.push(job.ref);
    else refs[job.field] = job.ref;
  }
  return refs;
}

export const uploadMethods = {
  retryImage(event) {
    if (this.data.busy || this.data.saving) return;
    const job = this.uploadJobs?.find(item => item.key === Number(event.currentTarget.dataset.key));
    if (job?.state !== 'failed') return;
    if (job.id) discard([job.id]);
    Object.assign(job, { id: '', state: 'queued', label: '等待上传', step: 0, percent: 0 });
    this.setData({ error: '', formError: '' });
    render(this);
    return drain(this);
  },
  onUnload() {
    this.persistDraft?.();
    this.cancelCompanySearch?.();
    this.uploadClosed = true;
    // If a submit is still in flight, only server-side reconciliation can decide.
    clearUploads(this, this.data.busy || this.data.saving);
  },
};
