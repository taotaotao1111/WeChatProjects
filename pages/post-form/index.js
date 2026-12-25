import { confirmDiscard, readDraft, writeDraft, removeDraft } from '../../services/alumni/drafts';
import { editPost, loadPost, publish, usingCloud } from '../../services/alumni/data';
import { highlightFields } from '../../services/alumni/post-options';
import { categories, districts, industries, validityDays } from '../../services/alumni/posts';

Page({
  data: {
    kind: '',
    title: '',
    description: '',
    editing: false,
    loading: false,
    usingCloud,
    categoryIndex: 0,
    industryIndex: 0,
    districtIndex: 0,
    validityIndex: 2,
    categories,
    industries,
    districts,
    validityOptions: validityDays.map((days) => days + ' 天'),
    descriptionLength: 0,
    highlightFields: [],
    highlightValues: {},
    submitting: false,
    error: '',
    draftStatus: '',
  },

  async onLoad({ kind, id }) {
    this.highlightDrafts = {};
    this.draftKey = (usingCloud ? 'cloud:' : 'local:') + (id ? 'edit:' + id : 'new:' + kind);
    if (id) {
      this.setData({ editing: true, loading: true });
      wx.setNavigationBarTitle({ title: '编辑发布' });
      try {
        const { post } = await loadPost(id);
        if (!post?.own || post.expired) throw new Error('这条信息暂无法编辑');
        this.postId = id;
        const categoryIndex = Math.max(0, categories.indexOf(post.category));
        const fields = highlightFields(categories[categoryIndex], post.kind);
        const highlightValues = post.highlights || Object.fromEntries(fields.map(({ key, label }) => [
          key, post.facts?.find((fact) => fact.label === label)?.value || '',
        ]));
        this.highlightDrafts[categories[categoryIndex]] = highlightValues;
        this.setData({
          kind: post.kind,
          title: post.title,
          description: post.description,
          descriptionLength: post.description.length,
          categoryIndex,
          highlightFields: fields,
          highlightValues,
          industryIndex: Math.max(0, industries.indexOf(post.industry)),
          districtIndex: Math.max(0, districts.indexOf(post.district)),
        });
      } catch (error) {
        this.setData({ error: error.message || '信息读取失败' });
      } finally {
        this.setData({ loading: false });
      }
      if (this.postId) await this.restoreDraft();
      return;
    }
    this.submissionId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    if (kind === 'opportunity' || kind === 'request') {
      this.setData({ kind, highlightFields: highlightFields(categories[0], kind) });
      wx.setNavigationBarTitle({ title: kind === 'opportunity' ? '发布资源' : '发布需求' });
      await this.restoreDraft();
    }
  },

  selectField(event) {
    const { field } = event.currentTarget.dataset;
    const index = Number(event.detail.value);
    const changes = { [field]: index, error: '' };
    if (field === 'categoryIndex') {
      const category = categories[index];
      changes.highlightFields = highlightFields(category, this.data.kind);
      changes.highlightValues = this.highlightDrafts[category] || {};
    }
    this.setData(changes);
    this.queueDraft();
  },

  onHighlightInput(event) {
    const category = categories[this.data.categoryIndex];
    const { key } = event.currentTarget.dataset;
    this.highlightDrafts[category] = { ...this.highlightDrafts[category], [key]: event.detail.value };
    this.setData({ highlightValues: this.highlightDrafts[category] });
    this.queueDraft();
  },

  onDescriptionInput(event) {
    this.setData({ description: event.detail.value, descriptionLength: event.detail.value.length });
    this.queueDraft();
  },

  onTitleInput(event) {
    this.setData({ title: event.detail.value });
    this.queueDraft();
  },

  async restoreDraft() {
    const { title, description, descriptionLength, categoryIndex, industryIndex, districtIndex, validityIndex, highlightFields: originalHighlights, highlightValues } = this.data;
    this.initialForm = { title, description, descriptionLength, categoryIndex, industryIndex, districtIndex, validityIndex, highlightFields: originalHighlights, highlightValues };
    const draft = readDraft(this.draftKey);
    if (draft) {
      const validIndex = (value, choices, fallback = 0) => Number.isInteger(value) && value >= 0 && value < choices.length ? value : fallback;
      const categoryIndex = validIndex(draft.categoryIndex, categories);
      this.highlightDrafts = draft.highlightDrafts && typeof draft.highlightDrafts === 'object' && !Array.isArray(draft.highlightDrafts) ? draft.highlightDrafts : {};
      this.submissionId = draft.submissionId || this.submissionId;
      this.setData({
        title: draft.title.slice(0, 40), description: draft.description.slice(0, 600), descriptionLength: draft.description.slice(0, 600).length,
        categoryIndex, industryIndex: validIndex(draft.industryIndex, industries), districtIndex: validIndex(draft.districtIndex, districts), validityIndex: validIndex(draft.validityIndex, validityDays, 2),
        highlightFields: highlightFields(categories[categoryIndex], this.data.kind), highlightValues: this.highlightDrafts[categories[categoryIndex]] || {}, draftStatus: '已恢复上次草稿',
      });
      this.draftDirty = true;
    }
    this.draftReady = true;
    if (this.draftDirty) this.warnBeforeLeave();
  },

  async discardDraft() {
    if (this.data.submitting || !await confirmDiscard()) return;
    clearTimeout(this.draftTimer);
    try { removeDraft(this.draftKey); } catch { this.setData({ draftStatus: '草稿清除失败' }); return; }
    this.draftDirty = false;
    wx.disableAlertBeforeUnload?.({ fail() {} });
    this.highlightDrafts = { [categories[this.initialForm.categoryIndex]]: this.initialForm.highlightValues };
    if (!this.postId) this.submissionId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    this.setData({ ...this.initialForm, draftStatus: '', error: '' });
  },

  warnBeforeLeave() {
    wx.enableAlertBeforeUnload?.({ message: '尚未提交，已填写内容将保留为本机草稿。', fail() {} });
  },

  queueDraft() {
    if (!this.draftReady || this.completed) return;
    this.draftDirty = true;
    this.warnBeforeLeave();
    clearTimeout(this.draftTimer);
    this.setData({ draftStatus: '正在保存草稿…' });
    this.draftTimer = setTimeout(() => this.persistDraft(), 350);
  },

  persistDraft() {
    clearTimeout(this.draftTimer);
    if (!this.draftReady || !this.draftDirty || this.completed) return;
    const { title, description, categoryIndex, industryIndex, districtIndex, validityIndex } = this.data;
    try {
      writeDraft(this.draftKey, { title, description, categoryIndex, industryIndex, districtIndex, validityIndex, highlightDrafts: this.highlightDrafts, submissionId: this.submissionId || '' });
      this.setData({ draftStatus: '草稿已保存到本机' });
    } catch {
      this.setData({ draftStatus: '草稿保存失败，请暂勿退出' });
      wx.enableAlertBeforeUnload?.({ message: '草稿保存失败，退出可能丢失填写内容。', fail() {} });
    }
  },

  onHide() { this.persistDraft(); },
  onUnload() { this.persistDraft(); clearTimeout(this.draftTimer); },

  async submit(event) {
    const { kind, submitting, categoryIndex, industryIndex, districtIndex, validityIndex } = this.data;
    if (!kind || submitting) return;

    this.setData({ submitting: true, error: '' });
    let post;
    try {
      const values = {
        title: event.detail.value.title,
        description: event.detail.value.description,
        highlights: Object.fromEntries(this.data.highlightFields.map(({ key }) => [key, event.detail.value[key] || ''])),
        category: categories[categoryIndex],
        industry: industries[industryIndex],
        district: districts[districtIndex],
        days: validityDays[validityIndex],
      };
      this.setData({ title: values.title, description: values.description, descriptionLength: values.description.length });
      this.highlightDrafts[values.category] = values.highlights;
      this.draftDirty = true;
      this.persistDraft();
      post = this.postId ? await editPost(this.postId, values) : await publish(kind, values, this.submissionId);
    } catch (error) {
      const message = error.message || '发布失败，请重试';
      this.setData({ submitting: false, error: message });
      wx.showToast({ title: message, icon: 'none' });
      return;
    }

    this.completed = true;
    clearTimeout(this.draftTimer);
    wx.disableAlertBeforeUnload?.({ fail() {} });
    try { removeDraft(this.draftKey); } catch { /* A successful publish must not be presented as failed. */ }
    wx.redirectTo({
      url: '/pages/detail/index?id=' + post.id,
      fail: () => wx.switchTab({ url: '/pages/index/index' }),
    });
  },
});
