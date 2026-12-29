// SPDX-License-Identifier: GPL-3.0-or-later
import { openFind } from './find.mjs';
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { join, parse } from 'node:path';
import { click,reveal,inspect, openTool } from '../support/controls.mjs';
import { openFirstPresetGroup,resetAll, textButton,choose,panel,Blocked } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { settledPhoto, settledReset } from './smoke.mjs';

export async function preferencesMatrix(t) {
  // Only controls with local effects. Never press relaunch, benchmarks, downloads,
  // external links, credential/service actions, native color/file dialogs.
  const unsafe=new Set(['Window renderer','Edit on the GPU','GPU','Device','Shared-memory frames','Check automatically']);
  await click(t,'button[data-tour="prefs"]');
  for(const tab of ['New Photos','General','Performance']) {
    await textButton(t,'.prefs-tabs',tab);
    const labels=await t.driver.observe(()=>[...document.querySelectorAll('.prefs [data-pref-label]')].map(e=>e.dataset.prefLabel));
    for(const label of labels) {
      const row=`.prefs [data-pref-label=${JSON.stringify(label)}]`;
      if(unsafe.has(label)){t.measure({name:label,status:'blocked',reason:'hardware/restart/network prerequisite'});continue;}
      if(label==='AI Denoise'){
        // In place asks first, over the whole window: see the question, keep DNG files, and that stays chosen
        await textButton(t,`${row} .segmented`,'In place');
        await until(()=>t.driver.observe(()=>!!document.querySelector('.modal[role="alertdialog"][aria-labelledby="inplace-title"]')),'the In place warning');
        await t.evidence(`${tab}-${labels.indexOf(label)}-inplace-warning`);
        await textButton(t,'.modal[aria-labelledby="inplace-title"] .modal-foot','Keep DNG files');
        await until(()=>t.driver.observe(()=>!document.querySelector('[aria-labelledby="inplace-title"]')),'the In place warning closes');
        assert.equal(await t.driver.observe(s=>document.querySelector(`${s} .segmented button.active`)?.textContent.trim(),row),'DNG file','Keep DNG files leaves DNG file chosen');
        continue;
      }
      const checkbox=await t.driver.observe(s=>!!document.querySelector(`${s} input[type=checkbox]`),row);
      const select=await t.driver.observe(s=>!!document.querySelector(`${s} select`),row);
      if(checkbox){
        const selector=`${row} input[type=checkbox]`,before=await reveal(t,selector);
        if(before.disabled){t.measure({name:label,status:'blocked',reason:'disabled prerequisite'});continue;}
        // a switch that asks the app first (AI assistant) settles a moment later
        const settled=on=>until(async()=>{const c=await t.driver.observe(inspect,selector);return c.checked===on&&!c.disabled;},`${label} ${on?'on':'off'}`,10000);
        await click(t,selector);await settled(!before.checked);await t.evidence(`${tab}-${labels.indexOf(label)}-toggle`);
        await click(t,selector);await settled(before.checked);
      }else if(select){
        const selector=`${row} select`,before=await reveal(t,selector);
        if(before.disabled)continue;
        for(const o of before.options.filter(o=>!o.disabled)){await choose(t,selector,o.value);await t.evidence(`${tab}-${labels.indexOf(label)}-${o.value.replace(/[^a-z0-9]/gi,'-')}`);}
        await choose(t,selector,before.value);
      }else{
        const selectors=await t.driver.observe(s=>[...document.querySelectorAll(`${s} .segmented button, ${s} .pref-swatches button`)].map(e=>({text:e.textContent.trim(),aria:e.getAttribute('aria-label'),
          on:e.classList.contains('active')||e.classList.contains('on')||e.getAttribute('aria-pressed')==='true'||e.getAttribute('aria-checked')==='true'})),row);
        const pick=async o=>{if(o.aria)await click(t,`${row} button[aria-label=${JSON.stringify(o.aria)}]`);else await textButton(t,`${row} .segmented`,o.text);};
        for(const o of selectors){await pick(o);await t.evidence(`${tab}-${labels.indexOf(label)}-${selectors.indexOf(o)}`);}
        // leave the setting as found: a later case expects Simple editing, the default canvas and the dark theme
        const original=selectors.find(o=>o.on);if(original)await pick(original);
      }
    }
  }
  await textButton(t,'.prefs-foot','Done');
}
export async function sliderWheel(t) {
  await click(t,'button[data-tour="prefs"]');await textButton(t,'.prefs-tabs','General');
  const toggle='.prefs [data-pref-label="Scroll adjusts sliders"] input[type=checkbox]';
  if((await reveal(t,toggle)).checked)await click(t,toggle);
  await textButton(t,'.prefs-foot','Done');await openTool(t,'adjust');await panel(t,'basic');
  const selector='[data-control-id="exposure"] input[type=range]';let s=await reveal(t,selector);
  const before=+s.value;await t.driver.wheel(s.x,s.y,-40);
  assert.equal(+(await t.driver.observe(inspect,selector)).value,before,'wheel off scrolls rather than changes value');
  await click(t,'button[data-tour="prefs"]');await textButton(t,'.prefs-tabs','General');await click(t,toggle);await textButton(t,'.prefs-foot','Done');
  s=await reveal(t,selector);await t.driver.wheel(s.x,s.y,-40);
  await until(async()=>+(await t.driver.observe(inspect,selector)).value!==before,'enabled wheel changes Exposure');
  await settledPhoto(t);await t.evidence('wheel-enabled');
}
export async function exportOptions(t) {
  await click(t,'button[data-tour="export"]');
  await until(()=>t.driver.observe(()=>!!document.querySelector('.modal.export')),'export dialog');
  // sections are keyed by an id, not by their (translated) title
  const sections=await t.driver.observe(()=>[...document.querySelectorAll('.export-section')].map(e=>e.dataset.exportSection));
  for(const id of sections){
    const section=`[data-export-section=${JSON.stringify(id)}]`;
    const open=await t.driver.observe(s=>document.querySelector(s)?.classList.contains('open'),section);
    if(!open)await click(t,`${section} > .export-section-head`);
    const seen=new Set();
    for(let pass=0;pass<30;pass++) {
      const fields=await t.driver.observe(s=>[...document.querySelectorAll(`${s} [data-export-field]`)].map(e=>({name:e.dataset.exportField,tag:e.tagName})),section);
      const entry=fields.find(f=>!seen.has(f.name));if(!entry)break;seen.add(entry.name);
      const field=entry.name;
      if(entry.tag==='SELECT'){
        const selector=`${section} select[data-export-field="${field}"]`,menu=await reveal(t,selector);
        if(menu.disabled)continue;
        for(const option of menu.options.filter(o=>!o.disabled)) {
          if(option.value.startsWith('ai')){t.measure({name:option.label,status:'blocked',reason:'AI model/hardware prerequisite'});continue;}
          await choose(t,selector,option.value);
          await t.evidence(`export-${field}-${option.value.replace(/[^a-z0-9]/gi,'-')}`);
        }
        await choose(t,selector,menu.value);
      } else {
        const selector=`${section} .segmented[data-export-field="${field}"]`;
        await reveal(t,selector);
        const state=await t.driver.observe(s=>({
          options:[...document.querySelectorAll(`${s} button`)].map(b=>({value:b.dataset.value??b.textContent.trim(),disabled:b.disabled||b.getAttribute('aria-disabled')==='true'})),
          active:document.querySelector(`${s} button.active`)?.dataset.value??null,
        }),selector);
        for(const option of state.options.filter(o=>!o.disabled)) {
          await click(t,`${selector} button[data-value=${JSON.stringify(option.value)}]`);
          await t.evidence(`export-${field}-${option.value.replace(/[^a-z0-9]/gi,'-')}`);
        }
        if(state.active!==null) await click(t,`${selector} button[data-value=${JSON.stringify(state.active)}]`);
      }
    }
  }
  // Settings and preview only: never native destination chooser or external editor.
  await textButton(t,'.export .modal-foot','Cancel');
}
export async function exportDestination(t) {
  const dialog = '.modal.export';
  const destination = `${dialog} [data-export-section="destination"]`;
  const folder = `${destination} select[data-export-field="folderMode"]`;
  const pattern = `${destination} input.field`;
  const path = `${destination} button.folder`;
  const present = selector => t.driver.observe(s => !!document.querySelector(s), selector);
  const open = async () => {
    await click(t, 'button[data-tour="export"]');
    await until(() => present(dialog), 'export dialog opens');
    if (!await present(folder)) await click(t, `${destination} > .export-section-head`);
  };
  const exportTo = async file => {
    await click(t, `${dialog} .modal-foot .primary`);
    await until(async () => (await stat(file).catch(() => null))?.size > 0, 'exported photo on disk', 30000);
    await until(async () => !await present(dialog), 'export dialog closes');
  };

  await open();
  const modes = await reveal(t, folder);
  assert.deepEqual(modes.options.map(option => option.value),
    ['source', 'sourceSubfolder', 'custom', 'customSubfolder']);
  const revealLabel = await t.driver.observe(s => document.querySelector(s)?.textContent,
    `${destination} label.check`);
  assert.match(revealLabel, /Show in File Manager when done/);
  const revealCheckbox = `${destination} label.check input`;
  if ((await reveal(t, revealCheckbox)).checked) await click(t, revealCheckbox);

  await choose(t, folder, 'customSubfolder');
  assert.ok(await present(path));
  assert.ok(await present(pattern));
  await choose(t, folder, 'source');
  assert.equal(await present(path), false);
  assert.equal(await present(pattern), false);

  const format = `${dialog} [data-export-section="format"]`;
  const formatPicker = `${format} select[data-export-field="format"]`;
  if (!await present(formatPicker)) await click(t, `${format} > .export-section-head`);
  await choose(t, formatPicker, 'png');
  const file = `${parse(t.fixture.file).name}.png`;

  await exportTo(join(t.fixtureDir, file));
  await open();
  await choose(t, folder, 'sourceSubfolder');
  assert.equal((await reveal(t, pattern)).value, 'Export');

  await click(t, `${dialog} button[title="new preset from the settings as they are now"]`);
  await click(t, `${dialog} input[placeholder="preset name"]`);
  await t.driver.keys(...'Source subfolder', '\uE007');
  await choose(t, folder, 'custom');
  assert.equal(await present(pattern), false);
  await textButton(t, `${dialog} .export-presets`, 'Source subfolder (edited)');
  await until(async () => (await t.driver.observe(inspect, folder))?.value === 'sourceSubfolder',
    'saved preset restores the relative destination');
  await t.evidence('source-subfolder-preset');
  await exportTo(join(t.fixtureDir, 'Export', file));
}

// Find's filter rows and the editor each opens beneath it (an accordion: one
// editor open at a time, in one scroll region).
export async function filters(t) {
  await openFind(t);
  await until(()=>t.driver.observe(()=>!!document.querySelector('.find-pop')),'Find popup');
  const categories=await t.driver.observe(()=>[...document.querySelectorAll('.find-pop .fr-row')].map(e=>({
    id:e.id,name:e.querySelector('.fr-title').textContent,
  })));
  assert(categories.length>0);
  for(const [index,{id,name}] of categories.entries()){
    const row=`.find-pop .fr-row[id=${JSON.stringify(id)}]`;
    if(!await t.driver.observe(s=>document.querySelector(s)?.getAttribute('aria-expanded')==='true',row))
      await click(t,row);
    const open=await t.driver.observe(()=>[...document.querySelectorAll('.find-pop .fr-row[aria-expanded="true"] .fr-title')].map(e=>e.textContent));assert.deepEqual(open,[name]);
    assert(await t.driver.observe(()=>!!document.querySelector('.find-pop .fr-editor')),'the editor is under its row');
    await t.evidence(`filter-${index}`);
  }
  await t.driver.keys('\uE00C');
}
export async function presets(t) {
  // the baseline is the photo's defaults: Reset All clears the New Photos preset by design
  await openTool(t,'adjust');await resetAll(t);await pause(300);
  const baseline=await settledPhoto(t);await openTool(t,'presets');await openFirstPresetGroup(t);
  const tiles=await t.driver.observe(()=>[...document.querySelectorAll('.tile')].map(e=>e.title));
  if(!tiles.length)throw new Blocked('No expanded preset tiles; requires a preset fixture/group');
  let last;
  for(const name of tiles){
    const selector=`.tile[title=${JSON.stringify(name)}]`;const p=await reveal(t,selector);await t.driver.point(p.x,p.y);
    last=await settledPhoto(t);await t.evidence(`preset-${tiles.indexOf(name)}`);
  }
  await openTool(t,'adjust');await resetAll(t);await settledReset(t,baseline,last,'reset-all');await t.evidence('reset-all');
}
export async function shortcuts(t){await click(t,'button[title^="keyboard shortcuts"]');await reveal(t,'.shortcuts');await t.evidence('shortcuts');await textButton(t,'.shortcuts .modal-foot','Done');}
