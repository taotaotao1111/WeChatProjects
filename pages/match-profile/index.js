import { loadMatchProfile, saveMatchProfile } from '../../services/alumni/data';

Page({
  data: {
    loading: true, saving: false, enabled: true, error: '',
    interests: ['企业合作', '跨境物流', '建筑工程', '建筑设计', '养老服务', '互联网', '制造业', '金融', '求职招聘', '创业合作', '职业发展', '生活互助', '兴趣社交'],
    tags: [], tagText: '',
  },

  async onLoad() {
    this.setData({ loading: true, error: '' });
    try {
      const profile = await loadMatchProfile();
      this.setData({ ...profile, ...this.tagFields(profile.tags.join('、')) });
    } catch (error) {
      this.setData({ error: error.message || '暂时无法读取需求画像' });
    } finally { this.setData({ loading: false }); }
  },

  toggle(event) {
    this.setData({ enabled: event.detail.value });
  },

  parseTags(value) {
    return [...new Set(value.split(/[,，、]/).map((tag) => tag.trim()).filter(Boolean))];
  },

  tagFields(value) {
    const tags = this.parseTags(value);
    return { tagText: value, selectedTags: Object.fromEntries(tags.map((tag) => [tag, true])) };
  },

  selectTag(event) {
    const tag = event.currentTarget.dataset.tag;
    const tags = this.parseTags(this.data.tagText);
    const next = tags.includes(tag) ? tags.filter((item) => item !== tag) : [...tags, tag];
    if (next.length > 5) {
      wx.showToast({ title: '最多选择 5 个标签', icon: 'none' });
      return;
    }
    this.setData(this.tagFields(next.join('、')));
  },

  tagInput(event) {
    this.setData(this.tagFields(event.detail.value));
  },

  async save(event) {
    if (this.data.saving) return;
    const { industry, role, city, intent } = event.detail.value;
    this.setData({ saving: true, saveError: '' });
    try {
      await saveMatchProfile({ enabled: this.data.enabled, industry, role, city, intent, tags: this.parseTags(this.data.tagText) });
      wx.showToast({ title: '画像已保存', icon: 'success' });
      wx.navigateBack();
    } catch (error) {
      this.setData({ saveError: error.message });
    } finally { this.setData({ saving: false }); }
  },
});
