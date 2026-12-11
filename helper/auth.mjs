// Only inspect visible account controls. Never return user names or account data.
export function accountStatus(i) {
  const visible=selector=>[...document.querySelectorAll(selector)].filter(el=>
    el.getClientRects().length && getComputedStyle(el).visibility!=='hidden');
  const controls=[
    '[data-widget="profileLogo"],[data-widget="profileMenuAnonymous"],[data-widget="profileMenu"]',
    '.navbar-pc__link,header a,header button,.navbar-pc__item',
    '[class*="RedHeaderProfileItem"],[class*="RedHeaderNavigation"] button,header a,header button'
  ];
  const labels=visible(controls[i]).flatMap(e=>[e.innerText,e.getAttribute('aria-label'),e.title])
    .filter(Boolean).map(t=>t.trim().replace(/\s+/g,' '));
  if(labels.some(t=>/^(войти|вход|войти в профиль|sign in|log in|войти или зарегистрироваться)$/i.test(t)))return 'out';
  if(labels.some(t=>/^(выйти|sign out|log out)$/i.test(t)))return 'in';
  if(i===0){
    if(visible('[data-widget="profileMenuAnonymous"]').length)return 'out';
    if(visible('[data-widget="profileLogo"] a[href*="/my/main"]').some(a=>
      a.innerText.trim() && !/^(профиль|личный кабинет|profile)$/i.test(a.innerText.trim())))return 'in';
  }
  if(i===1 && visible('a.header__balance--wallet').some(e=>/\d/.test(e.innerText)))return 'in';
  if(i===2 && visible('a[class*="RedHeaderProfileItem"][href$="/account"] img').length &&
    visible('a[href$="/order-list"]').length)return 'in';
  return null;
}
