/**
 * 画面探针共用：把场景里的敌人压掉，避免它们走进画面 / 开枪 / 中弹
 * 让两帧差分里混进假信号。这是测试夹具，不改游戏代码。
 *
 * 服务器每 0.5s 重发 mobs 快照，所以必须持续清，不能只清一次。
 * 已生成的 avatar 留在场景里，直接隐藏它们的 group。
 */
export async function quietScene(page) {
  await page.evaluate(() => {
    const tf = window.terrafront;
    if (!tf || window.__probeQuiet) return;
    const silence = () => {
      tf.net?.mobs?.clear();
      for (const m of tf.mobs?.values?.() ?? []) {
        if (m.avatar?.group) m.avatar.group.visible = false;
      }
    };
    silence();
    window.__probeQuiet = setInterval(silence, 100);
  });
}

export async function restoreScene(page) {
  await page.evaluate(() => {
    if (window.__probeQuiet) { clearInterval(window.__probeQuiet); delete window.__probeQuiet; }
    const tf = window.terrafront;
    for (const m of tf?.mobs?.values?.() ?? []) {
      if (m.avatar?.group) m.avatar.group.visible = true;
    }
  });
}
