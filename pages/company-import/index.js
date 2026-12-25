import { uploadImage } from '../../services/alumni/image-upload';
import { managedCompany, startManagement, withdrawPost, importCompany, companyImports, companyContact } from '../../services/alumni/data';
import { readPackage } from '../../services/alumni/company-package';

Page({
  data: { rows: [], results: [], busy: false, error: '', loading: false, more: false },
  onLoad({ id } = {}) {
    this.activeId = this.focusId = id || '';
    this.setData({ focused: !!id });
  },
  onShow() { this.refresh(); },
  async onPullDownRefresh() {
    try { if (!this.data.busy) await this.refresh(); } finally { wx.stopPullDownRefresh(); }
  },
  showAll() {
    if (this.data.loading || this.data.busy) return;
    this.focusId = this.activeId = '';
    this.setData({ focused: false, confirmId: '' });
    this.refresh();
  },
  cancelManagement() { this.setData({ confirmId: '' }); },
  async operate(event) {
    if (this.data.busy || this.data.loading) return;
    const { id, mine, confirm } = event.currentTarget.dataset;
    if (!mine && !(confirm && this.data.confirmId === id)) {
      this.setData({ confirmId: id });
      return;
    }
    this.setData({ busy: true, error: '', confirmId: '' });
    try {
      if (!mine) {
        await startManagement(id);
      }
      this.toggled = true;
      this.activeId = mine && this.activeId === id ? '' : id;
      if (mine) return await this.loadPanel(this.activeId);
      await this.refresh();
    } catch (e) { this.setData({ error: e.message }); }
    finally { this.setData({ busy: false }); }
  },
  async removePost(event) {
    if (this.data.busy || this.data.loading) return;
    this.setData({ busy: true, error: '' });
    try {
      const result = await wx.showModal({ title: '下架这条内容？', content: '下架后将停止公开展示。' });
      if (result.confirm) {
        await withdrawPost(event.currentTarget.dataset.id);
        await this.refresh();
      }
    } catch (e) { this.setData({ error: e.message }); }
    finally { this.setData({ busy: false }); }
  },
  onReachBottom() { if (this.data.more && !this.data.busy) this.refresh(true); },
  async refresh(append = false) {
    if (this.data.loading) return;
    this.setData({ loading: true, error: '' });
    try {
      const page = await companyImports(append ? this.cursor : '', this.focusId);
      this.cursor = page.cursor;
      const rows = (append ? this.data.rows.concat(page.items) : page.items).map(row => ({
        ...row, initials: row.name.replace(/^上海市?/, '').slice(0, 2) || '企',
      }));
      if (rows.length === 1 && rows[0].mine && !this.toggled) this.activeId = rows[0].id;
      this.setData({ rows, more: page.hasMore, active: null });
      if (rows.some(r => r.mine && r.id === this.activeId)) await this.loadPanel(this.activeId);
    } catch (e) { this.setData({ error: e.message }); }
    finally { this.setData({ loading: false }); }
  },
  async loadPanel(companyId) {
    this.setData({ active: null });
    if (!companyId) return;
    const { id, jobDrafts, publications } = await managedCompany(companyId);
    this.setData({ active: { id, jobs: jobDrafts.filter(j => !j.submitted).map(j => ({ index: j.index, title: j.title })),
          posts: publications.map(p => ({ id: p.id, title: p.title,
            status: p.withdrawn ? '已下架' : p.reviewStatus === 'pending' ? '审核中' : p.reviewStatus === 'rejected' ? '未通过' : p.expired ? '已到期' : '展示中' })) } });
  },
  async contact(event) {
    try {
      const c = await companyContact(event.currentTarget.dataset.id);
      const content = [c.name, c.title, c.organization, c.phone, c.email, c.wechat && '微信 ' + c.wechat, c.address].filter(Boolean).join('\n');
      wx.showModal({ title: '仅供内部核验', content: content || '暂无联系人', showCancel: false });
    } catch (e) { this.setData({ error: e.message }); }
  },
  async choose() {
    if (this.data.busy || this.data.loading) return;
    this.setData({ busy: true, results: [], error: '' });
    try {
      const { tempFiles } = await wx.chooseMessageFile({ count: 10, type: 'file', extension: ['zip','json'] });
      const { confirm } = await wx.showModal({ title: '导入 ' + tempFiles.length + ' 份企业资料？',
        content: '企业简介、资质、动态及需求会在目录展示。请先核实内容并移除正文中的私人联系方式。联系人和招聘草稿默认不公开。重复企业将跳过。', confirmText: '确认导入' });
      if (!confirm) return;
      const results = [];
      for (const file of tempFiles) {
        try {
          const pkg = await readPackage(file);
          if (!pkg?.company?.full_name) throw new Error('缺少企业全称');
          const { company, contact, logo, qualifications, related_entities, affiliations, news, jobs, cooperation_needs } = pkg;
          const logoRef = logo ? await uploadImage(this, typeof logo === 'string' ? wx.base64ToArrayBuffer(logo) : logo, 'logo') : undefined;
          const result = await importCompany({ company, contact, logo: logoRef, qualifications, related_entities, affiliations, news, jobs, cooperation_needs });
          results.push({ name: result.name, label: result.duplicate ? '已存在，已跳过' : '已导入' });
        } catch (e) { results.push({ name: file.name, label: e.message || e.errMsg || '导入失败', failed: true }); }
        this.setData({ results: [...results] });
      }
      await this.refresh();
    } catch (e) {
      if (!e.errMsg?.includes('cancel')) this.setData({ error: e.message || '选择失败' });
    } finally { this.setData({ busy: false }); }
  },
});
