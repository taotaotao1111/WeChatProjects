import { loadRecommendations } from '../../services/alumni/data';

Page({
  data: { items: [], loading: true, error: '' },
  onShow() { return this.reload(); },
  async reload() {
    this.setData({ loading: true, error: '' });
    try {
      const { items, state } = await loadRecommendations();
      this.setData({ items, state });
    } catch (error) {
      this.setData({ error: error.message });
    } finally { this.setData({ loading: false }); }
  },
});
