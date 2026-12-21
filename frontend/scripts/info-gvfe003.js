// GV-FE-003: small behaviours for the About, Privacy Policy and Terms pages.
// - Table of contents: marks the section being read with aria-current and closes the mobile list after a choice.
// - "Change my analytics choice": calls the existing consent API from runtime/ga4.js (no inline handler).
// Makes no network request and stores nothing.
(function () {
  'use strict';

  function tableOfContents() {
    const toc = document.querySelector('[data-legal-toc]');
    if (!toc) return;
    const links = Array.from(toc.querySelectorAll('a[href^="#"]'));
    const mobile = toc.querySelector('details');
    links.forEach(link => link.addEventListener('click', () => { if (mobile) mobile.open = false; }));
    if (!('IntersectionObserver' in window)) return;
    const mark = id => links.forEach(link => {
      if (link.getAttribute('href') === '#' + id) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    });
    const sections = Array.from(document.querySelectorAll('.legal-body section[id]'));
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => { if (entry.isIntersecting) mark(entry.target.id); });
    }, { rootMargin: '-15% 0px -75% 0px' });
    sections.forEach(section => observer.observe(section));
  }

  function consentControl() {
    document.querySelectorAll('[data-gv-consent-reset]').forEach(button => {
      button.addEventListener('click', () => {
        if (window.GlobevoyConsent && typeof window.GlobevoyConsent.reset === 'function') window.GlobevoyConsent.reset();
      });
    });
  }

  function start() { tableOfContents(); consentControl(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
