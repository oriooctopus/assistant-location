// Home pins only Check in, so routes that used to have a Home button are opened by firing their action, as the layout sweep does.
const fire = async (page, a) => { await page.waitForSelector('[data-a="upset"]'); return page.evaluate((a) => { const m = document.querySelector('main'); m.insertAdjacentHTML('beforeend', `<span id="nav-fire" data-a="${a}">x</span>`); const el = document.getElementById('nav-fire'); el.click(); el.remove(); }, a); };
export const goFight = (page) => fire(page, 'go:fight');
export const openToAsk = (page) => fire(page, 'toask');
