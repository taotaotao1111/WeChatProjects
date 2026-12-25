import { avatarPath } from '../../services/alumni/account-avatar';
import { openDirectMessage } from '../../common/direct-message';
import { getDataRevision, loadCompany } from '../../services/alumni/data';

Page({
  data: { company: null, activities: [], loading: true, error: '', saved: false },
  onLoad({ id, contact }) {
    this.id = id;
    this.openContact = contact === '1';
    this.reload();
  },
  onShow() {
    if (this.data.company && this.revision !== getDataRevision()) this.reload();
  },
  async reload() {
    this.revision = getDataRevision();
    this.setData({ loading: true, error: '' });
    try {
      const company = this.id ? await loadCompany(this.id) : null;
      this.setData({
        company: company ? { ...company, logo: avatarPath(company.logoImage) || company.logo, cover: avatarPath(company.coverImage) || company.cover } : null,
        activities: [...(company?.offers || []), ...(company?.needs || [])],
        saved: Boolean(wx.getStorageSync('prototype:company-favorite:' + this.id)),
      });
      if (company && (!company.unclaimed || company.managed) && !company.operating && this.openContact) {
        this.openContact = false;
        this.contactCompany();
      }
    } catch (error) {
      this.setData({ error: error.message || '暂时无法加载企业' });
    } finally {
      this.setData({ loading: false });
    }
  },
  goBack() {
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/companies/index' }) });
  },

  toggleFavorite() {
    const saved = !this.data.saved;
    if (saved) wx.setStorageSync('prototype:company-favorite:' + this.id, true);
    else wx.removeStorageSync('prototype:company-favorite:' + this.id);
    this.setData({ saved });
  },

  claim() {
    wx.navigateTo({ url: '/pages/company-verify/index?claim=' + this.data.company.id });
  },
  openActivity(event) {
    if (this.data.company?.unclaimed && !this.data.company.managed) return;
    const { id, postId } = event.currentTarget.dataset;
    if (postId) openDirectMessage('post', postId);
    else if (this.data.company && id) openDirectMessage('company', this.data.company.id, String(id));
  },

  contactCompany() {
    const { company } = this.data;
    if (company?.operating) return wx.navigateTo({ url: '/pages/company-import/index?id=' + company.id });
    if (company) openDirectMessage('company', company.id);
  },
  onShareAppMessage() {
    const { company } = this.data;
    return company
      ? { title: company.name + '｜武理沪联', path: '/pages/company/index?id=' + encodeURIComponent(company.id) }
      : { title: '武理沪联｜校友企业', path: '/pages/companies/index' };
  },
});
