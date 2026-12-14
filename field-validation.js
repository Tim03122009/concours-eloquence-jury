/** Adresse mail : un seul @, partie locale et domaine bien formés, extension d’au moins 2 lettres. */
export function isValidEmail(raw) {
    const email = String(raw || '').trim();
    if (!email || email.length > 254) return false;
    const at = email.indexOf('@');
    if (at <= 0 || at !== email.lastIndexOf('@')) return false;
    const local = email.slice(0, at);
    const domain = email.slice(at + 1);
    if (local.length > 64) return false;
    if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
    if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return false;
    if (!domain || domain.length > 253 || domain.includes('..')) return false;
    const labels = domain.split('.');
    if (labels.length < 2) return false;
    const labelOk = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
    if (!labels.every(label => labelOk.test(label))) return false;
    return /^[A-Za-z]{2,}$/.test(labels[labels.length - 1]);
}

/**
 * Numéro français : 10 chiffres commençant par 0, ou indicatif +33 / 0033.
 * Espaces, points, tirets et le (0) après +33 sont ignorés.
 */
export function isValidFrenchPhone(raw) {
    let s = String(raw || '').trim().replace(/\u00a0/g, '');
    if (!s) return false;
    s = s.replace(/\(0\)/g, '').replace(/[\s.\-/()]/g, '');
    if (s.startsWith('0033')) s = '+33' + s.slice(4);
    if (s.startsWith('+33')) {
        let rest = s.slice(3);
        if (rest.startsWith('0')) rest = rest.slice(1);
        return /^[1-9]\d{8}$/.test(rest);
    }
    if (s.includes('+') || /[^\d]/.test(s)) return false;
    return /^0[1-9]\d{8}$/.test(s);
}

/**
 * Affichage : paires de chiffres.
 * +33 reste groupé, puis le premier chiffre (6 ou 7, ou un autre indicatif) est seul.
 * Exemples : 06 12 34 56 78 · +33 6 12 34 56 78
 */
export function formatFrenchPhone(raw) {
    const original = String(raw || '').trim();
    if (!original || !isValidFrenchPhone(original)) return original;
    let s = original.replace(/\u00a0/g, '').replace(/\(0\)/g, '').replace(/[\s.\-/()]/g, '');
    if (s.startsWith('0033')) s = '+33' + s.slice(4);
    if (s.startsWith('+33')) {
        let rest = s.slice(3);
        if (rest.startsWith('0')) rest = rest.slice(1);
        const first = rest.slice(0, 1);
        const pairs = rest.slice(1).match(/\d{2}/g) || [];
        return ['+33', first, ...pairs].join(' ');
    }
    return (s.match(/\d{2}/g) || []).join(' ');
}
