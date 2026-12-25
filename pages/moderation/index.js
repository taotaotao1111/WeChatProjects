import { previewAdminGrant, grantAdmin, revokeAdmin, seedExperiencePreview, experienceExamplesEnabled, experienceChannel, handlePromotionInquiry, loadCompanyEvidence, loadModeration, loadModerationStats, resolveReport, reviewVerification, reviewCompany, reviewIdentityPost, reviewIdentityPosts } from '../../services/alumni/data';

import { avatarPath } from '../../services/alumni/account-avatar';

const queues = [
  { id: 'company', label: '企业认证', title: '待审核企业', key: 'companyApplications' },
  { id: 'post', label: '内容审核', title: '待审核内容', key: 'pendingPosts' },
  { id: 'verification', label: '校友认证', title: '待审核校友认证', key: 'verifications' },
  { id: 'report', label: '举报', title: '待处理举报', key: 'reports' },
  { id: 'promotion', label: '推广咨询', title: '推广咨询', key: 'promotionInquiries' },
];
const batchLimit = 20;

Page({
  data: {
    verifications: [],
    reports: [],
    loading: true,
    busy: false,
    error: '',
    section: '',
    sections: [],
    total: 0,
    selectedPosts: {},
    selectedCount: 0,
  },

  onLoad({ claim } = {}) {
    if (claim) {
      this.claimId = claim;
      this.setData({ section: 'company' });
    }
  },
  onShow() {
    this.setData({ canSeedPreview: experienceExamplesEnabled && experienceChannel() !== 'release' });
    this.reload();
  },

  async reload() {
    const token = this.reloadToken = {};
    this.setData({ loading: true, error: '' });
    try {
      const result = await loadModeration();
      if (this.reloadToken !== token) return;
      if (this.claimId) {
        result.companyApplications = result.companyApplications.map(item => ({ ...item, focused: item.importId === this.claimId }))
          .sort((a, b) => Number(b.focused) - Number(a.focused));
        this.setData({ claimResolved: !result.companyApplications.some(item => item.focused) });
      }
      const sections = queues.map((queue) => ({ ...queue, count: result[queue.key]?.length || 0 }));
      const total = sections.reduce((sum, queue) => sum + queue.count, 0);
      sections.push({ id: 'stats', label: '数据', title: '平台数据' });
      if (result.canManageAdmins || this.data.canSeedPreview) sections.push({ id: 'settings', label: '设置', title: '工作台设置' });
      const active = sections.find((item) => item.id === this.data.section) || sections.find((item) => item.count) || sections[0];
      this.setData({ ...result, sections, total, section: active.id, sectionTitle: active.title, selectedPosts: {}, selectedCount: 0 });
      if (active.id === 'stats') await this.loadStats();
    } catch (error) {
      if (this.reloadToken === token) this.setData({ error: error.message || '暂时无法读取审核记录' });
    } finally {
      if (this.reloadToken === token) this.setData({ loading: false });
    }
  },

  async onPullDownRefresh() {
    try { if (!this.data.busy && !this.data.adminBusy) await this.reload(); }
    finally { wx.stopPullDownRefresh(); }
  },

  selectSection(event) {
    const active = this.data.sections.find((item) => item.id === event.currentTarget.dataset.id);
    if (!active) return;
    this.setData({ section: active.id, sectionTitle: active.title });
    if (active.id === 'stats') this.loadStats();
  },

  async loadStats() {
    if (this.data.statsLoading) return;
    this.setData({ statsLoading: true, statsError: '' });
    try {
      this.setData({ stats: await loadModerationStats() });
    } catch (error) {
      this.setData({ statsError: error.message || '暂时无法读取平台数据' });
    } finally {
      this.setData({ statsLoading: false });
    }
  },

  selectPost(event) {
    const { id } = event.currentTarget.dataset;
    const selectedPosts = { ...this.data.selectedPosts };
    if (event.detail.value.length && this.data.selectedCount >= batchLimit) {
      this.setData({ selectedPosts });
      wx.showToast({ title: '每批最多选择 20 条', icon: 'none' });
      return;
    }
    if (event.detail.value.length) selectedPosts[id] = true;
    else delete selectedPosts[id];
    this.setData({ selectedPosts, selectedCount: Object.keys(selectedPosts).length });
  },

  togglePostSelection() {
    const items = this.data.selectedCount ? [] : this.data.pendingPosts.slice(0, batchLimit);
    this.setData({ selectedPosts: Object.fromEntries(items.map(({ id }) => [id, true])), selectedCount: items.length });
  },

  async reviewSelected(event) {
    const ids = Object.keys(this.data.selectedPosts);
    const { status } = event.currentTarget.dataset;
    if (!ids.length || this.data.busy) return;
    const reject = status === 'rejected';
    this.setData({ busy: true });
    try {
      const { confirm, content } = await wx.showModal({
        title: (reject ? '驳回 ' : '通过 ') + ids.length + ' 条内容？',
        ...(reject ? { editable: true, placeholderText: '填写这些内容的共同驳回原因' } : { content: '通过后，符合发布条件的内容将对用户可见。' }),
        confirmText: reject ? '驳回' : '通过',
      });
      if (!confirm) return;
      const result = await reviewIdentityPosts(ids, status, content || '');
      const titles = new Map(this.data.pendingPosts.map(({ id, title }) => [id, title]));
      await this.reload();
      if (result.failed.length) {
        await wx.showModal({
          title: '已处理 ' + result.updated + ' 条，' + result.failed.length + ' 条未处理',
          content: result.failed.slice(0, 3).map(({ id, message }) => titles.get(id) + ' · ' + message).join('\n'),
          showCancel: false,
        });
      } else wx.showToast({ title: '已处理 ' + result.updated + ' 条', icon: 'success' });
    } catch (error) {
      wx.showToast({ title: error.message || '批量处理失败', icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async addAdmin(event) {
    if (this.data.adminBusy) return;
    const code = event.detail.value.accountCode.trim().toLowerCase();
    this.setData({ adminBusy: true, adminError: '' });
    try {
      const candidate = await previewAdminGrant(code);
      if (candidate.alreadyAdmin) {
        this.setData({ adminError: '该账号已经是管理员' });
        return;
      }
      const { confirm } = await wx.showModal({
        title: '添加管理员',
        content: '允许「' + candidate.name + '」处理认证、审核和举报？',
        confirmText: '添加',
      });
      if (!confirm) return;
      await grantAdmin(code);
      await this.reload();
      wx.showToast({ title: '已添加管理员', icon: 'success' });
    } catch (error) {
      this.setData({ adminError: error.message });
    } finally {
      this.setData({ adminBusy: false });
    }
  },

  async removeAdmin(event) {
    if (this.data.adminBusy) return;
    const { id, name } = event.currentTarget.dataset;
    this.setData({ adminBusy: true, adminError: '' });
    try {
      const { confirm } = await wx.showModal({
        title: '移除管理权限',
        content: '移除「' + name + '」的小程序管理权限？',
        confirmText: '移除',
      });
      if (!confirm) return;
      await revokeAdmin(id);
      await this.reload();
      wx.showToast({ title: '已移除管理员', icon: 'success' });
    } catch (error) {
      this.setData({ adminError: error.message });
    } finally {
      this.setData({ adminBusy: false });
    }
  },

  async seedPreview() {
    if (this.data.seedingPreview) return;
    this.setData({ seedingPreview: true, previewResult: '' });
    try {
      const result = await seedExperiencePreview();
      this.setData({ previewResult: '云端已保存 ' + result.companies + ' 家示例企业、' + result.posts + ' 条示例内容' });
    } catch (error) {
      this.setData({ previewResult: error.message || '保存样例失败' });
    } finally {
      this.setData({ seedingPreview: false });
    }
  },

  async viewEvidence(event) {
    try {
      const evidence = await loadCompanyEvidence(event.currentTarget.dataset.id);
      const urls = [avatarPath(evidence.licenseImage), avatarPath(evidence.alumniProof)].filter(Boolean);
      if (urls.length) wx.previewImage({ urls });
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' });
    }
  },

  async handleDecision(event) {
    if (this.data.busy) return;
    const { id, type, status } = event.currentTarget.dataset;
    this.setData({ busy: true });
    try {
      let note = '';
      let days;
      if (status === 'rejected' || status === 'supplement') {
        const { confirm, content } = await wx.showModal({
          title: '填写未通过原因', editable: true, placeholderText: '说明需要补充的信息',
        });
        if (!confirm) return;
        note = content || '';
      }
      if (status === 'withdrawn') {
        const { confirm } = await wx.showModal({ title: '下架被举报的信息？', confirmText: '下架' });
        if (!confirm) return;
      }
      if (type === 'company' && status === 'approved') {
        const result = await wx.showModal({
          title: '企业认证有效期', editable: true, placeholderText: '天数，留空使用 365 天',
          content: '', confirmText: '通过',
        });
        if (!result.confirm) return;
        days = result.content?.trim() ? Number(result.content) : 365;
      }
      if (type === 'promotion') {
        const { confirm, content } = await wx.showModal({
          title: '记录推广跟进', editable: true, placeholderText: '填写跟进结果（选填）', confirmText: '保存',
        });
        if (!confirm) return;
        await handlePromotionInquiry(id, content?.trim() || '');
      }
      else if (type === 'company') await reviewCompany(id, status, note, days);
      else if (type === 'post') await reviewIdentityPost(id, status, note);
      else if (type === 'verification') await reviewVerification(id, status, note);
      else await resolveReport(id, status);
      await this.reload();
      wx.showToast({ title: '已处理', icon: 'success' });
    } catch (error) {
      wx.showToast({ title: error.message || '处理失败', icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },
});
