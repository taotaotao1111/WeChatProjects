import { initFormDraft, clearFormDraft, formDraftMethods } from '../../services/alumni/drafts';
import { loadVerification, verify, usingCloud } from '../../services/alumni/data';

Page({
  ...formDraftMethods,
  draftValues() { return { ...this.data.fields, degreeIndex: this.data.degreeIndex }; },
  resetForm() {
    this.setData({ fields: { name: '', college: '', major: '', year: '' }, degreeIndex: 0, error: '' });
  },
  data: {
    fields: {}, certification: null,
    usingCloud,
    loading: true,
    submitting: false,
    degreeOptions: ['请选择', '本科', '硕士', '博士'],
    degreeIndex: 0,
    error: '',
  },

  async onLoad() {
    const draft = initFormDraft(this, 'form:verify:' + (usingCloud ? 'cloud' : 'local'), ['name', 'college', 'major', 'year', 'degreeIndex']);
    if (draft) this.setData({ fields: draft, degreeIndex: draft.degreeIndex || 0 });
    try {
      const certification = await loadVerification();
      this.setData({ certification });
      if (certification && certification.status !== 'rejected') clearFormDraft(this);
    } catch (error) {
      this.setData({ error: '读取失败，请稍后重试。' });
    } finally {
      this.setData({ loading: false });
    }
  },

  selectDegree(event) {
    this.setData({ degreeIndex: Number(event.detail.value), error: '' });
    this.queueDraft();
  },

  async submit(event) {
    const { certification, degreeOptions, degreeIndex, loading, submitting } = this.data;
    if ((certification && certification.status !== 'rejected') || loading || submitting) return;
    this.persistDraft(event.detail.value);
    this.setData({ submitting: true });
    try {
      this.setData({
        certification: await verify({
          ...event.detail.value,
          degree: degreeIndex ? degreeOptions[degreeIndex] : '',
        }),
        error: '',
      });
      clearFormDraft(this);
      wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    } catch (error) {
      this.setData({ error: error.message || '提交失败，请重试。' });
    } finally {
      this.setData({ submitting: false });
    }
  },
});
