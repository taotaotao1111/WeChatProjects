Component({
  properties: { navigation: { type: Boolean, value: false } },
  data: { height: 0 },
  lifetimes: {
    attached() {
      const status = wx.getWindowInfo?.().statusBarHeight || 24;
      const capsule = wx.getMenuButtonBoundingClientRect?.();
      const navigationBottom = Math.max(status + 44, (capsule?.bottom || 0) + 8);
      this.setData({ height: this.properties.navigation ? navigationBottom : status });
    },
  },
});
