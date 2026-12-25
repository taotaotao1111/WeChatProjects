import { selectAlumniTab } from '../../common/alumni-tab';
import { loadCompanies } from '../../services/alumni/data';

Page({
  data: {
    query: '', industry: '', district: '', hiring: false,
    industries: ['全部', '物流贸易', '科技', '医疗', '制造', '建筑工程', '建筑设计', '养老服务', '互联网', '金融', '制造业', '汽车', '医疗健康', '教育', '其他'], activeOnly: false,
    companies: [], loading: false, error: '', hasMore: false,
  },
  onLoad() { this.reload(); },
  onShow() { selectAlumniTab(this); },
  search(event) {
    this.setData({ query: event.detail.value.trim() });
    this.reload();
  },
  selectIndustry(event) {
    const industry = event.currentTarget.dataset.industry;
    this.setData({ industry: industry === '全部' ? '' : industry });
    this.reload();
  },
  toggleDistrict() {
    this.setData({ district: this.data.district ? '' : '上海' });
    this.reload();
  },
  toggleActivity() {
    this.setData({ activeOnly: !this.data.activeOnly });
    this.reload();
  },
  toggleHiring() {
    this.setData({ hiring: !this.data.hiring });
    this.reload();
  },
  reload() {
    this.cursor = '';
    return this.fetchPage(false);
  },
  async fetchPage(append) {
    const revision = this.revision = (this.revision || 0) + 1;
    const { query, industry, district, hiring, activeOnly } = this.data;
    this.setData({ loading: true, error: '', ...(append ? {} : { companies: [], hasMore: false }) });
    try {
      const page = await loadCompanies({ query, industry, district, hiring, activeOnly, cursor: this.cursor, force: !append });
      if (revision !== this.revision) return;
      this.cursor = page.cursor;
      const { items } = page;
      const combined = append ? [...this.data.companies, ...items] : items;
      this.setData({ companies: [...new Map(combined.reverse().map((item) => [item.id, item])).values()].reverse(), hasMore: page.hasMore });
    } catch (error) {
      if (revision === this.revision) this.setData({ error: error.message || '暂时无法加载企业' });
    } finally {
      if (revision === this.revision) this.setData({ loading: false });
    }
  },
  more() {
    if (this.data.hasMore && !this.data.loading) return this.fetchPage(true);
  },
  retry() { return this.data.companies.length ? this.more() : this.reload(); },
  onReachBottom() { this.more(); },
  async onPullDownRefresh() {
    try { await this.reload(); } finally { wx.stopPullDownRefresh(); }
  },
});
