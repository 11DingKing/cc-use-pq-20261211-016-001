import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

export async function walk(page, logger, origin, model) {
  const select = selector => page.locator(selector);
  const click = selector => select(selector).click();
  const see = selector => select(selector).waitFor({state: 'visible'});
  async function text(selector, expected) {
    await page.waitForFunction(({selector, expected}) =>
      document.querySelector(selector)?.textContent.includes(expected), {selector, expected});
  }
  async function view(name, marker, phase) {
    if (phase) logger.boundary(phase);
    await click('[data-view="' + name + '"]');
    await see(marker);
  }
  async function operation(selector, revision, group='morning') {
    await click(selector);
    await text('#notice', '办理完成。');
    assert.equal(model.group(group).revision, revision);
  }
  await page.goto(origin);
  await see('[data-group="morning"]');
  await page.waitForLoadState('networkidle');
  const initial = await logger.metrics();

  logger.boundary('preparation');
  await click('[data-group="morning"]');
  await see('[data-prep="morning"]');
  await select('[name="count"]').fill('4');
  assert.equal(await select('[data-reserve]').isDisabled(), true);

  logger.boundary('forecast');
  await click('[data-forecast]');
  await see('[data-forecast-ready="true"]');
  assert.equal(model.group('morning').revision, 0);
  await operation('[data-save]', 1);
  await text('[data-prep-version]', '1');
  await operation('[data-reserve]', 2);
  await text('[data-prep-version]', '2');
  assert.deepEqual(model.group('morning').allocation.filter(item => item.food === 'flour').map(item => [item.lot, item.grams]),
    [['F-A', 280], ['F-B', 40]]);
  const original = model.group('morning');

  logger.boundary('competing-plan');
  await click('[data-group="family"]');
  await see('[data-prep="family"]');
  await select('[name="count"]').fill('8');
  await click('[data-forecast]');
  await see('[data-forecast-ready="true"]');
  await operation('[data-save]', 1, 'family');
  await text('[data-prep-version]', '1');
  // 竞争组锁定 8 人份额后，面粉自由余量仅剩 20 g，晨间组插班差额无法满足。
  await operation('[data-reserve]', 2, 'family');
  assert.equal(model.group('family').state, 'reserved');
  assert.deepEqual(model.group('morning'), original);

  await click('[data-group="morning"]');
  await see('[data-prep="morning"]');
  await view('teaching', '[data-teaching]', 'stages');
  assert.equal(await select('[data-step="mix"]').isDisabled(), true);
  await text('[data-step-status="mix"]', '待领取食材');
  logger.boundary('explanation');
  await click('[data-lesson="mix"]');
  await see('[data-explanation="mix"]');
  await page.getByRole('button', {name:'查看英文'}).click();
  await page.getByText('Compare the labelled quantities.').waitFor();
  await page.getByRole('button', {name:'收起讲解'}).click();

  await view('materials', '[data-materials]', 'materials');
  const issueUrl = origin + '/api/group/morning/issue';
  let intercepted = 0;
  await page.route(issueUrl, async route => {
    if (intercepted++) return route.continue();
    const reply = await route.fetch();
    assert.equal(reply.status(), 201);
    await route.abort('failed');
  });
  await click('[data-issue="F-A"]');
  await text('#notice', '办理回执暂未收到。');
  assert.equal(model.group('morning').revision, 3);
  await page.getByRole('button', {name:'重新确认'}).click();
  await text('#notice', '已取回原办理结果。');
  await page.unroute(issueUrl);
  assert.equal(model.group('morning').history.filter(event => event.kind === 'issue').length, 1);
  assert.equal(model.group('morning').revision, 3);
  await view('teaching', '[data-teaching]');
  assert.equal(await select('[data-step="mix"]').isDisabled(), true);
  await view('materials', '[data-materials]');
  await operation('[data-issue="F-B"]', 4);
  await operation('[data-issue="W-A"]', 5);
  await view('teaching', '[data-teaching]');
  assert.equal(await select('[data-step="fold"]').isDisabled(), true);
  await operation('[data-step="mix"]', 6);
  const firstDemoAt = model.group('morning').done.mix;

  // 迟到插班：竞争组占着面粉，插班 3 人差额 240 g 无法满足，409 且工作版不变。
  await view('prep', '[data-prep="morning"]', 'addon-blocked');
  await click('[data-addon-open]');
  await see('[data-addon-dialog]');
  await select('[name="count"]').fill('3');
  await click('[data-addon-check]');
  await see('[data-addon-ready="false"]');
  await click('[data-addon-confirm]');
  await text('#notice', '自由余量不足以覆盖插班差额');
  assert.equal(model.group('morning').revision, 6);
  assert.equal(model.group('morning').addon ?? null, null);
  await page.keyboard.press('Escape');
  await select('[data-addon-dialog]').waitFor({state:'detached'});

  // 竞争组释放后撤回争用，晨间组插班 2 人成功。
  await click('[data-group="family"]');
  await see('[data-prep="family"]');
  await operation('[data-cancel]', 3, 'family');
  await click('[data-group="morning"]');
  await see('[data-prep="morning"]');
  logger.boundary('addon');
  await click('[data-addon-open]');
  await see('[data-addon-dialog]');
  await select('[name="count"]').fill('2');
  await click('[data-addon-check]');
  await see('[data-addon-ready="true"]');
  await operation('[data-addon-confirm]', 7);
  assert.equal(model.group('morning').plan.count, 6);
  assert.deepEqual(model.group('morning').allocation.filter(a => a.addon && a.food === 'flour')
    .map(a => [a.lot, a.grams]), [['F-B', 160]]);
  // 同物理批次 F-B 同时承载原示范 40 g（已发）与插班增补 160 g（未发），各自独立记账。
  assert.deepEqual(model.group('morning').allocation.filter(a => a.lot === 'F-B')
    .map(a => [a.grams, a.issued, Boolean(a.addon)]), [[40, 40, false], [160, 0, true]]);

  // 增补未发前撤回，人数与备料恢复到插班前；随后重新办理插班。
  await view('materials', '[data-materials]', 'addon-withdraw');
  await click('[data-withdraw-open]');
  await see('[data-addon-dialog]');
  await operation('[data-withdraw-confirm]', 8);
  assert.equal(model.group('morning').plan.count, 4);
  assert.equal(model.group('morning').allocation.some(a => a.addon), false);
  assert.equal(model.group('morning').done.mix, firstDemoAt);
  await view('prep', '[data-prep="morning"]', 'addon-readd');
  await click('[data-addon-open]');
  await select('[name="count"]').fill('2');
  await click('[data-addon-check]');
  await see('[data-addon-ready="true"]');
  await operation('[data-addon-confirm]', 9);
  assert.equal(model.group('morning').plan.count, 6);

  // 增补条目与原条目同批次共存；历史已发的 40 g 状态不变，新增须发料确认。
  await view('materials', '[data-materials]', 'addon-issue');
  const addonLots = model.group('morning').allocation.filter(a => a.addon).map(a => a.id);
  let revision = 9;
  for (const entry of addonLots) {
    await operation('[data-issue="' + entry + '"]', ++revision);
  }
  assert.equal(model.group('morning').allocation.find(a => a.lot === 'F-A' && !a.id).issued, 280);
  // 任一增补已发料后撤回被拒绝。
  await click('[data-withdraw-open]');
  await see('[data-addon-dialog]');
  await click('[data-withdraw-confirm]');
  await text('#notice', '插班增补食材已有发放');
  assert.equal(model.group('morning').revision, revision);
  await page.keyboard.press('Escape');

  // 原示范保留首次完成时间；补领到位后确认迟到学员补做，再推进后续环节。
  await view('teaching', '[data-teaching]', 'addon-catchup');
  assert.equal(model.group('morning').done.mix, firstDemoAt);
  await text('[data-step-status="mix"]', '待插班补做');
  await operation('[data-catchup="mix"]', ++revision);
  await view('materials', '[data-materials]');
  for (const entry of model.group('morning').allocation.filter(a => !a.issued).map(a => a.id ?? a.lot)) {
    await operation('[data-issue="' + entry + '"]', ++revision);
  }
  await view('teaching', '[data-teaching]');
  // fold/tell 在插班后才首次确认，前置已覆盖全组，确认即覆盖，无需单独补做。
  await operation('[data-step="fold"]', ++revision);
  await operation('[data-step="tell"]', ++revision);
  assert.deepEqual(model.group('morning').covered, ['mix', 'fold', 'tell']);
  logger.boundary('record');
  await operation('[data-finish]', ++revision);
  await see('[data-record="morning"]');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', {name:'下载课后记录'}).click(),
  ]);
  const slip = await readFile(await download.path(), 'utf8');
  assert.ok(slip.includes('F-A · 累计实发 280 g'));
  assert.ok(slip.includes('F-B · 累计实发 200 g'));
  assert.ok(slip.includes('插班补做'));
  assert.ok(slip.includes('6 人'));

  await view('history', '[data-history]', 'history');
  await page.getByText('领料 面粉 · 280 g').waitFor();
  await page.getByText('迟到插班 · 增加 2 人').first().waitFor();
  logger.boundary('pantry');
  await click('#pantry');
  await see('[data-pantry]');
  logger.boundary('stock-detail');
  await click('[data-food-detail="flour"]');
  await see('[data-food="flour"]');
  const flour = model.supply().find(row => row.id === 'flour');
  assert.deepEqual([flour.held, flour.issued, flour.free], [0, 480, 500]);

  logger.boundary('records-index');
  await click('#records');
  await click('[data-record-link="morning"]');
  await see('[data-record="morning"]');
  await page.waitForLoadState('networkidle');
  const end = await logger.metrics();
  return {
    requests: logger.rows(),
    initial,
    end,
    result: {
      group: model.group('morning'),
      record: model.record('morning'),
      slip,
      supply: model.supply(),
      competitor: model.group('family'),
      history: model.history('morning'),
    },
  };
}
