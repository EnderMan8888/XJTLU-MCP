import type { UploadFile } from '../infrastructure/upload-file.ts'
import { LMC_ORIGIN } from '../shared/lmc.ts'

const assignmentControls = `
  const fileManagerFor = draft => {
    const fieldset = draft.id && document.getElementById(draft.id + '_fieldset');
    const wrappers = [fieldset && draft.form.contains(fieldset) ? fieldset : null, draft.closest('.fitem'), draft.parentElement];
    for (const wrapper of wrappers) {
      const managers = wrapper?.querySelectorAll('[id^="filemanager-"].fm-loaded');
      if (managers?.length === 1) return managers[0];
    }
    return null;
  };
  const acceptDeclaration = (form, allowed, activate) => {
    const fields = [...form.querySelectorAll('input[type=checkbox][name=submissionstatement]')];
    if (fields.length > 1) return false;
    const declaration = fields[0];
    if (!declaration || declaration.checked) return true;
    if (!allowed || declaration.matches(':disabled') || !declaration.getClientRects().length ||
        getComputedStyle(declaration).visibility !== 'visible') return false;
    if (!activate) return true;
    declaration.click();
    return declaration.checked;
  };
`

export function lmcAssignmentUploadScript(cmid: string, name: string, mode: 'inspect' | 'start' | 'verify', file?: UploadFile,
  acceptAcademicDeclaration = false): string {
  return `(() => {
    const page = new URL(location.href), id = ${JSON.stringify(cmid)};
    const mode = ${JSON.stringify(mode)}, name = ${JSON.stringify(name)};
    if (page.origin !== ${JSON.stringify(LMC_ORIGIN)} || page.pathname !== '/mod/assign/view.php' ||
        page.searchParams.get('id') !== id || page.searchParams.get('action') !== 'editsubmission' ||
        page.searchParams.has('begin') || page.searchParams.has('userid') ||
        !['page-mod-assign-view','page-mod-assign-editsubmission'].includes(document.body?.id)) return 'unavailable';
    const draft = document.querySelector('form input[type=hidden][name=files_filemanager]');
    const form = draft?.form, target = form && new URL(form.getAttribute('action') || page.href, document.baseURI);
    if (!target || target.origin !== page.origin || target.pathname !== page.pathname || form.getAttribute('method')?.toLowerCase() !== 'post' ||
        form.querySelector('input[type=hidden][name=id]')?.value !== id ||
        form.querySelector('input[type=hidden][name=action]')?.value !== 'savesubmission' ||
        !/^[1-9]\\d*$/.test(draft.value)) return 'unavailable';
    ${assignmentControls}
    const manager = fileManagerFor(draft);
    if (!manager || !document.body.classList.contains('dndsupported')) return 'waiting';
    if (manager.closest('.disabled') || draft.matches(':disabled')) return 'unavailable';
    if (manager.classList.contains('fm-updating')) return 'waiting';
    const files = [...manager.querySelectorAll('.fp-content .fp-filename')];
    const exists = files.some(node => node.textContent.trim().normalize('NFC').toLowerCase() === name.normalize('NFC').toLowerCase());
    if (mode === 'verify') return exists ? 'uploaded' : 'waiting';
    if (exists) return 'duplicate';
    if (!acceptDeclaration(form, ${acceptAcademicDeclaration}, mode === 'start')) return 'declaration';
    if (mode === 'inspect') return 'ready';
    const dropTarget = manager.classList.contains('filemanager-container') ? manager : manager.querySelector('.filemanager-container') || manager;
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob(${JSON.stringify(file?.bytes.toString('base64') ?? '')}), char => char.charCodeAt(0));
    data.items.add(new File([bytes], name));
    const handled = !dropTarget.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    return handled ? 'started' : 'unavailable';
  })()`
}

export type LmcSubmissionStep = 'save' | 'status' | 'offer' | 'confirm'

export function lmcAssignmentSubmissionScript(cmid: string, name: string, step: LmcSubmissionStep, acceptAcademicDeclaration = false): string {
  return `(() => {
    const page = new URL(location.href), id = ${JSON.stringify(cmid)}, step = ${JSON.stringify(step)};
    const name = ${JSON.stringify(name)}.normalize('NFC');
    const assignmentPage = url => url.origin === ${JSON.stringify(LMC_ORIGIN)} && url.pathname === '/mod/assign/view.php';
    if (!assignmentPage(page) || page.searchParams.has('begin') || page.searchParams.has('userid')) return 'unavailable';
    const current = page.searchParams.get('action') || 'view';
    if (!['page-mod-assign-view', 'page-mod-assign-' + current].includes(document.body?.id)) return 'unavailable';
    if (page.searchParams.get('id') !== id || (step === 'save' ? current !== 'editsubmission' :
        step === 'confirm' ? current !== 'submit' : current !== 'view')) return 'unavailable';
    const visible = node => node && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
    const main = document.querySelector('#region-main');
    if (!main) return 'unavailable';
    ${assignmentControls}
    if (step === 'status' || step === 'offer') {
      const table = main.querySelector('.submissionstatustable');
      const hasFile = Array.from(table?.querySelectorAll('a[href]') || []).some(link => {
        const href = new URL(link.href, page.href);
        return href.origin === page.origin && href.pathname.startsWith('/pluginfile.php/') &&
          href.pathname.includes('/assignsubmission_file/submission_files/') && link.textContent.trim().normalize('NFC') === name;
      });
      if (!hasFile) return 'unavailable';
      if (table.querySelector('.submissionstatussubmitted')) return 'submitted';
      if (!table.querySelector('.submissionstatusdraft')) return 'unavailable';
      if (step === 'status') return 'draft';
    }
    const action = {save:'savesubmission',offer:'submit',confirm:'confirmsubmit'}[step];
    const matched = [...main.querySelectorAll('form')].filter(form => {
      const url = new URL(form.getAttribute('action') || page.href, document.baseURI);
      const hidden = key => form.querySelector('input[type=hidden][name="'+key+'"]')?.value;
      const method = (form.getAttribute('method') || 'get').toLowerCase();
      return assignmentPage(url) && ['', '_self'].includes(form.getAttribute('target') || '') &&
        (method === 'post' || step === 'offer' && method === 'get') &&
        (hidden('id') || url.searchParams.get('id')) === id && (hidden('action') || url.searchParams.get('action')) === action &&
        !url.searchParams.has('userid') && (step === 'save' || !hidden('userid'));
    });
    if (matched.length === 1) {
      const [form] = matched;
      if (step === 'save') {
        const draft = form.querySelector('input[type=hidden][name=files_filemanager]');
        const manager = draft && fileManagerFor(draft);
        if (!manager || ![...manager.querySelectorAll('.fp-content .fp-filename')].some(entry => entry.textContent.trim().normalize('NFC') === name)) return 'unavailable';
      }
      if (form.querySelector('input[type=checkbox][required]:not([name=submissionstatement]):not(:checked)')) return 'declaration';
      const controls = [...form.querySelectorAll(step === 'offer' ? 'button[type=submit], input[type=submit]' :
        'input[type=submit][name=submitbutton], button[type=submit][name=submitbutton]')].filter(button =>
          visible(button) && !button.disabled && !button.hasAttribute('formaction') && !button.hasAttribute('formtarget') && !button.hasAttribute('formmethod'));
      if (controls.length !== 1) return 'unavailable';
      if (!acceptDeclaration(form, ${acceptAcademicDeclaration}, true)) return 'declaration';
      setTimeout(() => HTMLFormElement.prototype.requestSubmit.call(form, controls[0]), 0);
      return 'started';
    }
    if (step === 'offer' && matched.length === 0) {
      const links = [...main.querySelectorAll('a[href]')].filter(link => {
        const url = new URL(link.href, page.href);
        return assignmentPage(url) && url.searchParams.get('id') === id && url.searchParams.get('action') === 'submit' &&
          [...url.searchParams.keys()].every(key => key === 'id' || key === 'action') && visible(link);
      });
      if (links.length === 1) { setTimeout(() => location.assign(links[0].href), 0); return 'started'; }
    }
    return 'unavailable';
  })()`
}
