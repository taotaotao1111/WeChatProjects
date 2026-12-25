import { loadMyReports } from '../../services/alumni/data';

const statuses = {
  pending: '待处理', withdrawing: '处理中', dismissed: '审核后未下架', withdrawn: '已下架',
};

Page({
  data: { items: [], loading: true, hasMore: false, error: '' },

  onShow() { return this.reload(); },

  async reload() {
    this.cursor = '';
    return this.fetchPage(false);
  },

  async onPullDownRefresh() {
    try { await this.reload(); } finally { wx.stopPullDownRefresh(); }
  },

  onReachBottom() { return this.loadMore(); },

  loadMore() {
    if (this.cursor && !this.data.loading) return this.fetchPage(true);
  },

  async fetchPage(append) {
    const token = this.loadToken = {};
    this.setData({ loading: true, error: '' });
    try {
      const result = await loadMyReports(append ? this.cursor : '');
      if (this.loadToken !== token) return;
      this.cursor = result.cursor;
      const items = result.items.map((item) => ({
        ...item,
        statusText: statuses[item.status] || '处理中',
        date: new Date((item.reviewedAt || item.createdAt) + 8 * 3600000).toISOString().slice(0, 10),
      }));
      this.setData({ items: append ? [...this.data.items, ...items] : items, hasMore: Boolean(this.cursor) });
    } catch (error) {
      if (this.loadToken === token) this.setData({ error: error.message || '暂时无法读取举报记录' });
    } finally {
      if (this.loadToken === token) this.setData({ loading: false });
    }
  },

  retry() { return this.cursor ? this.loadMore() : this.reload(); },
});
