import { openDirectMessage } from '../../common/direct-message';
import { openOutgoingRequests } from '../../common/alumni-tab';
import { loadPost, recordMatchBrowse, reportPost, saveFavorite, usingCloud } from '../../services/alumni/data';
import { avatarPath } from '../../services/alumni/account-avatar';
import { expiryText } from '../../services/alumni/post-options';

Page({
  data: {
    post: null,
    contactRequest: null,
    expiryText: '',
    usingCloud,
    loading: true,
    loadError: false,
    saved: false,
    saving: false,
  },

  onLoad({ id, recommended }) {
    this.postId = id;
    this.fromRecommendation = recommended === '1';
    wx.hideShareMenu();
  },

  onShow() {
    this.reloadPost();
  },

  async reloadPost({ force = false } = {}) {
    const token = this.detailToken = {};
    this.setData({ loading: true, loadError: false });
    try {
      const { post, request, saved } = this.postId ? await loadPost(this.postId, { force }) : {};
      if (this.detailToken !== token) return;
      const { avatar, ...publicAuthor } = post?.author || {};
      const visiblePost = post ? { ...post, images: (post.images || []).map(avatarPath).filter(Boolean), expired: post.expiresAt ? post.expiresAt <= Date.now() : post.expired, author: { ...publicAuthor, avatarSrc: avatarPath(avatar) } } : null;
      if (visiblePost && !visiblePost.withdrawn && !visiblePost.expired) wx.showShareMenu({ menus: ['shareAppMessage'] }); else wx.hideShareMenu();
      this.setData({ post: visiblePost, expiryText: expiryText(post?.expiresAt), contactRequest: request ? { id: request.id, message: request.message, status: request.status } : null, saved: Boolean(saved) });
      if (usingCloud && visiblePost && !visiblePost.preview && !visiblePost.own && !visiblePost.withdrawn && !visiblePost.expired && !this.matchBrowseRecorded) {
        this.matchBrowseRecorded = true;
        recordMatchBrowse(this.postId, this.fromRecommendation).catch(() => { this.matchBrowseRecorded = false; });
      }
    } catch (error) {
      if (this.detailToken === token) this.setData({ loadError: true });
    } finally {
      if (this.detailToken === token) this.setData({ loading: false });
    }
  },

  async onPullDownRefresh() {
    try { await this.reloadPost({ force: true }); } finally { wx.stopPullDownRefresh(); }
  },

  previewPostImage(event) {
    wx.previewImage({ current: event.currentTarget.dataset.url, urls: this.data.post.images });
  },

  onShareAppMessage() {
    const post = this.data.post;
    if (!post || post.withdrawn || post.expired) return { title: '武理沪联｜校友广场', path: '/pages/index/index' };
    return { title: post.title, path: '/pages/detail/index?id=' + encodeURIComponent(post.id), imageUrl: '/images/shanghai-hero.jpg' };
  },

  openHome() {
    wx.switchTab({ url: '/pages/index/index' });
  },

  openRequests: openOutgoingRequests,

  async report() {
    const { post } = this.data;
    if (!usingCloud || !post || post.preview || post.own || post.withdrawn) return;
    try {
      const { confirm, content } = await wx.showModal({
        title: '举报信息', editable: true, placeholderText: '请说明举报原因（最多 120 字）',
      });
      if (!confirm) return;
      await reportPost(post.id, content);
      const receipt = await wx.showModal({
        title: '举报已提交', content: '处理结果会显示在「我的 → 我的举报」。',
        confirmText: '查看记录', cancelText: '完成',
      });
      if (receipt.confirm) wx.navigateTo({ url: '/pages/report-history/index' });
    } catch (error) {
      wx.showToast({ title: error.message || '提交失败', icon: 'none' });
    }
  },

  async savePost() {
    const { post, saved, saving, loading } = this.data;
    if (!post || saving || loading) return;
    this.setData({ saving: true });
    try {
      this.setData({ saved: await saveFavorite(post.id, !saved) });
    } catch (error) {
      wx.showToast({ title: '收藏失败，请重试', icon: 'none' });
    } finally {
      this.setData({ saving: false });
    }
  },

  openContact() {
    const { post, contactRequest, loading, loadError } = this.data;
    if (!post || post.own || post.expired || post.withdrawn || loading || loadError) return;
    if (usingCloud || post.preview) {
      openDirectMessage('post', post.id);
      return;
    }
    if (contactRequest) return;
    wx.navigateTo({ url: '/pages/contact/index?id=' + post.id });
  },
});
