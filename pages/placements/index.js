import { addPlacement, searchPlacementCompanies, loadCompany, loadPlacements, setPlacementEnabled, updatePlacementPayment } from '../../services/alumni/data';
import { uploadMethods, enqueue, clearUploads, readyImages } from '../../services/alumni/upload-queue';
import { chooseImages } from '../../services/alumni/image-upload';

const types = ['banner', 'company', 'feed'];
const names = { banner: '首页 Banner', company: '企业专区置顶', feed: '信息流置顶' };
const format = (value) => new Date(value + 8 * 3600000).toISOString().slice(0, 16);
const dateTime = (date, time) => Date.parse(date + 'T' + time + ':00+08:00');

Page({
  data: {
    imageErrors: {},
    items: [], companies: [], posts: [], loading: true, error: '', editing: false, saving: false,
    types: types.map((type) => names[type]), typeIndex: 0, targetOptions: ['企业主页', '企业发布详情'],
    targetIndex: 0, imagePath: '', companyId: '', companyName: '', postId: '', postName: '',
    firstFrame: false, paid: false, companyQuery: '', searching: false, companyHint: '',
  },

  onLoad() { this.reload(); },
  ...uploadMethods,

  async reload() {
    this.setData({ loading: true, error: '' });
    try {
      const now = Date.now();
      const placements = await loadPlacements();
      this.setData({ items: placements.map((item) => ({
        ...item, typeLabel: names[item.type],
        timing: format(item.startAt).replace('T', ' ') + ' 至 ' + format(item.endAt).replace('T', ' '),
        ended: item.endAt <= now,
        statusText: item.endAt <= now ? '已结束' : !item.enabled ? '已下架' : item.startAt > now ? '待上线' : '投放中',
      })) });
    } catch (error) {
      this.setData({ error: error.message || '暂时无法读取推广排期' });
    } finally { this.setData({ loading: false }); }
  },

  async onPullDownRefresh() {
    try { if (!this.data.saving) await this.reload(); } finally { wx.stopPullDownRefresh(); }
  },

  openForm() {
    this.cancelCompanySearch();
    const now = format(Date.now());
    const end = format(Date.now() + 7 * 86400000);
    this.setData({
      editing: true, typeIndex: 0, targetIndex: 0, companyId: '', companyName: '', postId: '', postName: '',
      imagePath: '', imageErrors: {}, companies: [], posts: [], firstFrame: false, paid: false, formError: '',
      companyQuery: '', searching: false, companyHint: '',
      startDate: now.slice(0, 10), startTime: now.slice(11), endDate: end.slice(0, 10), endTime: end.slice(11),
    });
  },

  closeForm() {
    if (this.data.saving) return;
    this.cancelCompanySearch();
    clearUploads(this);
    this.setData({ editing: false, imagePath: '' });
  },
  changeType(event) {
    if (this.data.saving) return;
    const typeIndex = Number(event.detail.value);
    if (typeIndex !== 0) {
      clearUploads(this);
      this.setData({ imagePath: '', imageErrors: {} });
    }
    this.setData({ typeIndex });
  },
  changeTarget(event) { this.setData({ targetIndex: Number(event.detail.value) }); },
  changeTime(event) { this.setData({ [event.currentTarget.dataset.field]: event.detail.value }); },
  changePaid(event) { this.setData({ paid: event.detail.value }); },
  changeFrame(event) { this.setData({ firstFrame: event.detail.value }); },

  cancelCompanySearch() {
    clearTimeout(this.searchTimer);
    this.searchToken = null;
    this.companyToken = null;
  },

  onCompanyInput(event) {
    const companyQuery = event.detail.value;
    this.cancelCompanySearch();
    this.setData({
      companyQuery, companyId: '', companyName: '', postId: '', postName: '',
      companies: [], posts: [], companyHint: '', searching: Boolean(companyQuery.trim()), formError: '',
    });
    if (companyQuery.trim()) this.searchTimer = setTimeout(() => this.searchCompanies(), 350);
  },

  async searchCompanies() {
    clearTimeout(this.searchTimer);
    const query = this.data.companyQuery.trim();
    if (this.data.companyId) return;
    if (!query) {
      this.setData({ companyHint: '请输入企业名称或关键词' });
      return;
    }
    const token = this.searchToken = {};
    this.setData({ searching: true, companyHint: '', companies: [] });
    try {
      const { items } = await searchPlacementCompanies(query);
      if (this.searchToken !== token) return;
      this.setData({ companies: items, companyHint: items.length ? '点选下方企业后再保存' : '没有找到已认证的企业，请换个关键词或先完成企业认证' });
    } catch (error) {
      if (this.searchToken === token) this.setData({ companyHint: error.message || '企业搜索失败，请点击搜索重试' });
    } finally {
      if (this.searchToken === token) this.setData({ searching: false });
    }
  },

  async selectCompany(event) {
    const { id, name } = event.currentTarget.dataset;
    this.cancelCompanySearch();
    const token = this.companyToken = {};
    this.setData({ companyId: id, companyName: name, companyQuery: name, postId: '', postName: '',
      posts: [], companies: [], formError: '', companyHint: '', searching: false });
    try {
      const company = await loadCompany(id);
      if (this.companyToken === token) this.setData({ posts: company?.recentPosts || [] });
    } catch (error) {
      if (this.companyToken === token) this.setData({ companyHint: '未能加载企业发布内容，可重新选择企业或粘贴内容编号' });
    }
  },

  selectPost(event) {
    const { id, title } = event.currentTarget.dataset;
    this.setData({ postId: id, postName: title });
  },

  async chooseImage() {
    const paths = await chooseImages(this, 'banner', { sourceType: ['album'] });
    if (!paths || !this.data.editing || this.data.typeIndex !== 0) return;
    this.setData({ imagePath: paths[0] });
    return enqueue(this, 'banner', paths);
  },

  async save(event) {
    if (this.data.saving || this.data.uploadStatus) return;
    const { companyId, typeIndex, targetIndex, postId, imagePath, startDate, startTime, endDate, endTime, firstFrame, paid } = this.data;
    const { title, note, targetId: manualPost } = event.detail.value;
    const type = types[typeIndex];
    const targetType = type === 'feed' || (type === 'banner' && targetIndex === 1) ? 'post' : 'company';
    const targetId = manualPost?.trim() || postId;
    if (!companyId) {
      this.setData({ formError: '请先从搜索结果中选择要推广的已认证企业' });
      wx.pageScrollTo({ selector: '#placement-company', offsetTop: -20 });
      if (!this.data.companies.length && !this.data.searching) this.searchCompanies();
      return;
    }
    const starts = dateTime(startDate, startTime);
    const ends = dateTime(endDate, endTime);
    const validationError = targetType === 'post' && !targetId ? '请选择要推广的企业发布内容' :
      type === 'banner' && !title?.trim() ? '请填写 Banner 标题' :
      type === 'banner' && !imagePath ? '请选择 Banner 图片' :
      !(ends > starts && ends > Date.now()) ? '结束时间必须晚于开始时间和当前时间' : '';
    if (validationError) {
      this.setData({ formError: validationError });
      return;
    }
    this.setData({ saving: true, formError: '' });
    try {
      const image = type === 'banner' ? readyImages(this).banner : '';
      await addPlacement({
        companyId, type, targetType, targetId, title, note, image, firstFrame, payment: paid ? 'paid' : 'unpaid',
        startAt: starts, endAt: ends,
      });
      clearUploads(this, true);
      this.setData({ editing: false, imagePath: '' });
      await this.reload();
      wx.showToast({ title: '推广排期已保存', icon: 'success' });
    } catch (error) {
      this.setData({ formError: error.message || '保存排期失败' });
    } finally { this.setData({ saving: false }); }
  },

  async togglePlacement(event) {
    if (this.data.saving) return;
    const { id, enabled } = event.currentTarget.dataset;
    this.setData({ saving: true });
    try {
      const { confirm } = await wx.showModal({ title: enabled ? '下架推广？' : '恢复推广？',
        content: enabled ? '下架后首页将隐藏此推广。' : '符合原排期和位置规则时，推广将恢复展示。' });
      if (!confirm) return;
      await setPlacementEnabled(id, !enabled);
      await this.reload();
    } catch (error) {
      wx.showToast({ title: error.message || '更新推广失败', icon: 'none' });
    } finally { this.setData({ saving: false }); }
  },

  async editPayment(event) {
    if (this.data.saving) return;
    const item = this.data.items.find(({ id }) => id === event.currentTarget.dataset.id);
    if (!item) return;
    this.setData({ saving: true });
    try {
      const { tapIndex } = await wx.showActionSheet({ itemList: ['已收款', '未收款'] });
      const { confirm, content } = await wx.showModal({
        title: '更新合作备注', editable: true, placeholderText: '填写线下合作备注（选填）', content: item.note || '',
      });
      if (!confirm) return;
      await updatePlacementPayment(item.id, tapIndex === 0 ? 'paid' : 'unpaid', content?.trim() || '');
      await this.reload();
    } catch (error) {
      if (!error.errMsg?.includes('cancel')) wx.showToast({ title: error.message || '更新收款状态失败', icon: 'none' });
    } finally { this.setData({ saving: false }); }
  },
});
