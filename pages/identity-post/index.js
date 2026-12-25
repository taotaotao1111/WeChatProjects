import { initFormDraft, clearFormDraft, formDraftMethods } from '../../services/alumni/drafts';
import { uploadMethods, enqueue, clearUploads, readyImages, removeUpload } from '../../services/alumni/upload-queue';
import { chooseImages } from '../../services/alumni/image-upload';
import { identityTypes } from '../../services/alumni/identity-types';
import { managedCompany, loadMyCompany, publishWithIdentity } from '../../services/alumni/data';
import { industries, districts } from '../../services/alumni/posts';

Page({
  ...formDraftMethods,
  ...uploadMethods,
  draftValues() {
    const { title, description, businessTags, phone, industryIndex, districtIndex, daysIndex } = this.data;
    return { title, description, businessTags, phone, industryIndex, districtIndex, daysIndex, submissionId: this.submissionId };
  },
  resetForm() {
    clearUploads(this);
    this.submissionId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    this.setData({ ...this.initialForm, imageErrors: {}, imagePaths: [], error: '' });
  },
  data: { imageErrors: {}, industries, districts, industryIndex: 0, districtIndex: 0, daysIndex: 0, loading: true, busy: false, imagePaths: [], error: '' },
  async onLoad({ authorType, index, job, managed }) {
    this.managed = managed;
    const type = Object.hasOwn(identityTypes, authorType) ? identityTypes[authorType][Number(index)] : null;
    if (!type) {
      this.setData({ loading: false, error: '请选择身份和发布类型' });
      return;
    }
    const company = authorType === 'company';
    try {
      const profile = company ? (managed ? await managedCompany(managed) : await loadMyCompany()) : null;
      if (company && !profile?.managed && profile?.status !== 'approved') throw new Error('企业认证有效后可发布');
      this.submissionId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
      this.draftKey = 'identity:' + authorType + ':' + type.name + (managed ? ':' + managed : '');
      const imported = company && type.name === '招聘' && job !== undefined ? profile.jobDrafts?.[Number(job)] : null;
      if (imported?.submitted) throw new Error('该岗位已提交，请返回企业查看');
      if (managed && imported) this.draftIndex = Number(job);
      if (imported) this.setData({ application: imported.applicationEmail, materialNote: imported.materials?.join('、') });
      if (imported) this.draftKey += ':' + profile.id + ':' + job;
      this.initialForm = { title: imported?.title || '', description: imported?.description || '', businessTags: '', phone: '',
        industryIndex: imported ? Math.max(industries.indexOf(profile.industry), 0) : 0, districtIndex: 0, daysIndex: 0 };
      const draft = initFormDraft(this, this.draftKey, [...Object.keys(this.initialForm), 'submissionId']) || this.initialForm;
      if (draft?.submissionId) this.submissionId = draft.submissionId;
      const days = company ? [30, 90] : [7, 30];
      this.setData({ authorType, type: type.name, companyName: profile?.name || '', days,
        phone: draft.phone || '', title: draft?.title || '', description: draft?.description || '', businessTags: draft?.businessTags || '',
        industryIndex: draft?.industryIndex || 0, districtIndex: draft?.districtIndex || 0, daysIndex: draft?.daysIndex || 0,
        daysLabels: days.map((day) => day + ' 天'), descriptionMax: company ? 2000 : 1000 });
    } catch (error) {
      this.setData({ error: error.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  select(event) {
    this.setData({ [event.currentTarget.dataset.field]: Number(event.detail.value) });
    this.queueDraft();
  },
  input(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value });
    this.queueDraft();
  },
  async pickImages() {
    const count = 9 - this.data.imagePaths.length;
    if (count <= 0) return;
    const paths = await chooseImages(this, 'post', { count });
    if (!paths) return;
    this.setData({ imagePaths: [...this.data.imagePaths, ...paths] });
    return enqueue(this, 'post', paths);
  },
  removeImage(event) {
    if (this.data.busy) return;
    removeUpload(this, event.currentTarget.dataset.index);
    this.setData({ imagePaths: this.data.imagePaths.filter((path, index) => index !== event.currentTarget.dataset.index) });
  },
  async submit(event) {
    const { authorType, type, days, daysIndex, industryIndex, districtIndex, busy } = this.data;
    if (busy || this.data.uploadStatus || !type) return;
    this.persistDraft(event.detail.value);
    this.setData({ busy: true, error: '' });
    try {
      const images = readyImages(this, true);
      const post = await publishWithIdentity({ images,
        ...event.detail.value, managedId: this.managed, draftIndex: this.draftIndex, authorType, type, days: days[daysIndex],
        industry: industries[industryIndex], district: districts[districtIndex], submissionId: this.submissionId,
      });
      clearUploads(this, true);
      clearFormDraft(this);
      wx.redirectTo({ url: '/pages/detail/index?id=' + post.id, fail: () => wx.switchTab({ url: '/pages/profile/index' }) });
    } catch (error) {
      this.setData({ busy: false, error: error.message });
    }
  },
});
