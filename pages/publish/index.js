import { selectAlumniTab } from '../../common/alumni-tab';
import { loadMyCompany, usingCloud } from '../../services/alumni/data';
import { identityTypes } from '../../services/alumni/identity-types';

Page({
  data: { identity: 'personal', identityTypes, usingCloud, company: null, loading: true, error: '' },
  onShow() {
    selectAlumniTab(this);
    this.loadCompany();
  },
  async loadCompany() {
    this.setData({ loading: true, error: '' });
    try {
      this.setData({ company: await loadMyCompany() });
    } catch (error) {
      this.setData({ error: error.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  choosePersonalType(event) {
    const indexes = event.currentTarget.dataset.group === 'work' ? [0, 1] : [2, 3, 4];
    wx.showActionSheet({
      itemList: indexes.map((index) => identityTypes.personal[index].name),
      success: ({ tapIndex }) => {
        const index = indexes[tapIndex];
        const url = usingCloud ? '/pages/identity-post/index?authorType=personal&index=' + index
          : '/pages/post-form/index?kind=' + identityTypes.personal[index].kind;
        wx.navigateTo({ url });
      },
    });
  },
  openCompanyPublish() {
    if (this.data.company?.status === 'approved') this.setData({ identity: 'company' });
    else wx.navigateTo({ url: '/pages/company-verify/index' });
  },
  chooseIdentity(event) {
    this.setData({ identity: event.currentTarget.dataset.identity });
  },
});
