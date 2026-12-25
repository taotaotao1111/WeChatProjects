import { initFormDraft, clearFormDraft, formDraftMethods } from '../../services/alumni/drafts';
import { managedCompany, loadCompany, loadMyCompany, saveCompany, submitCompany, usingCloud } from '../../services/alumni/data';
import { avatarPath } from '../../services/alumni/account-avatar';
import { uploadMethods, enqueue, clearUploads, readyImages } from '../../services/alumni/upload-queue';
import { chooseImages } from '../../services/alumni/image-upload';
import { expiryText } from '../../services/alumni/post-options';

const statuses = { pending: '审核中', approved: '已认证', rejected: '未通过', supplement: '待补充', expired: '已到期' };

Page({
  ...formDraftMethods,
  ...uploadMethods,
  draftValues() {
    return { ...this.data.fields, contactVisibility: this.data.channels.filter(c => c.checked).map(c => c.key) };
  },
  changeVisibility(event) {
    this.setData({ channels: this.data.channels.map(c => ({ ...c, checked: event.detail.value.includes(c.key) })) });
    this.queueDraft();
  },
  resetForm() {
    clearUploads(this);
    this.setData({ ...this.initialForm, imageErrors: {}, licenseImage: '', alumniProof: '', error: '' });
  },
  prepareDraft() {
    const { edit, company, fields, channels, logo, cover } = this.data;
    const target = this.managed ? 'managed:' + this.managed : this.claim ? 'claim:' + this.claim : edit ? 'edit:' + company?.id : 'apply';
    const keys = edit ? ['tagline', 'address', 'phone', 'clearPhone', 'description', 'businessTags', 'contactVisibility']
      : ['name', 'licenseNumber', 'alumniRelation', 'industry', 'district', 'tagline'];
    const draft = initFormDraft(this, 'form:company:' + target, keys);
    if (!edit && ['approved', 'pending'].includes(company?.status)) {
      clearFormDraft(this);
      return;
    }
    const base = { ...fields, phone: '', clearPhone: [] };
    for (const key of keys) if (base[key] === undefined) base[key] = '';
    this.initialForm = { fields: base, channels, logo: logo || '', cover: cover || '' };
    this.setData({
      fields: { ...base, ...draft },
      channels: draft?.contactVisibility ? channels.map(c => ({ ...c, checked: draft.contactVisibility.includes(c.key) })) : channels,
    });
  },
  data: { imageErrors: {}, usingCloud, loading: true, busy: false, edit: false, fields: {}, statusText: '', expiry: '', error: '' },
  onLoad({ edit, claim, managed }) {
    this.managed = managed;
    if (managed) wx.setNavigationBarTitle({ title: '代运营 · 编辑主页' });
    this.claim = claim;
    if (claim) wx.setNavigationBarTitle({ title: '认领企业' });
    this.setData({ edit: edit === '1' });
    return this.reload();
  },
  showCompany(company) {
    this.setData({
      channels: ['phone','email','wechat'].filter(k => company?.privateContact?.[k]).map(key => ({
        key, label: { phone: '手机', email: '邮箱', wechat: '微信' }[key],
        value: company.privateContact[key], checked: Boolean(company.contactVisibility?.includes(key)),
      })),
      company, logo: avatarPath(company?.logoImage) || company?.logo || '', cover: avatarPath(company?.coverImage),
      fields: { ...company, businessTags: company?.businessTags?.join('，') || '' },
      statusText: company?.managed ? '管理员代运营' : statuses[company?.status] || '未认证',
      expiry: expiryText(company?.certificationExpiresAt),
    });
  },
  async reload() {
    this.setData({ loading: true, error: '', loadFailed: false });
    try {
      const current = this.managed ? await managedCompany(this.managed) : await loadMyCompany();
      this.showCompany(current);
      if (this.claim) {
        if (['pending','approved','expired'].includes(current?.status)) throw new Error('当前账号已关联企业，请使用未绑定企业的负责人账号');
        const source = await loadCompany(this.claim);
        if (!source?.unclaimed) throw new Error('该企业已被认领或下架');
        const { name, industry, district, tagline } = source;
        this.setData({ claiming: true, fields: { name, industry, district, tagline } });
      }
      this.prepareDraft();
    } catch (error) { this.setData({ error: error.message, loadFailed: true }); }
    finally { this.setData({ loading: false }); }
  },
  async pickImage(event) {
    const { field } = event.currentTarget.dataset;
    const paths = await chooseImages(this, field);
    if (!paths) return;
    this.setData({ [field]: paths[0] });
    return enqueue(this, field, paths);
  },
  async submit(event) {
    if (this.data.busy || this.data.uploadStatus) return;
    this.setData({ busy: true, error: '' });
    try {
      this.persistDraft(event.detail.value);
      const visibility = event.detail.value.contactVisibility || [];
      if (this.data.edit && this.data.channels.length) event.detail.value.contactVisibility = visibility;
      if (visibility.some(k => !this.data.company?.contactVisibility?.includes(k))) {
        const modal = await wx.showModal({ title: '公开所选联系方式？', content: '所有访客均可查看和复制。请确认已取得联系人同意。', confirmText: '确认公开' });
        if (!modal.confirm) return;
      }
      const action = this.data.edit ? saveCompany : submitCompany;
      if (!this.data.edit && (!this.data.licenseImage || !this.data.alumniProof)) throw new Error('请上传营业执照和校友关系证明');
      const images = readyImages(this);
      const saved = await action({ ...event.detail.value, managedId: this.managed, importId: this.claim, clearPhone: event.detail.value.clearPhone?.includes('clear') || false, ...images });
      clearFormDraft(this);
      this.showCompany(saved);
      this.setData({ imageErrors: {}, licenseImage: '', alumniProof: '' });
      if (this.data.edit) this.prepareDraft();
      clearUploads(this, true);
      wx.showToast({ title: this.data.edit ? '已保存' : '已提交审核', icon: 'success' });
      wx.pageScrollTo({ scrollTop: 0 });
    } catch (error) {
      this.setData({ error: error.message });
    } finally {
      this.setData({ busy: false });
    }
  },
});
