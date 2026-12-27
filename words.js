// Classifies a word as 'noun', 'proper', 'other' or 'unknown' using the WordNet dictionary.
const fs = require('fs');
const path = require('path');
const dir = require('wordnet-db').path;
const lines = f => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(l => l && l[0] !== ' ');

const common = new Set(), proper = new Set(), other = new Set();
for (const line of lines('data.noun')) {
    const f = line.split(' ');
    for (let i = 0, n = parseInt(f[3], 16); i < n; i++) {
        const w = f[4 + i * 2];
        // Capitalised entries are names; all-caps ones (TV, DVD) are everyday abbreviations.
        (/^[A-Z]/.test(w) && w !== w.toUpperCase() ? proper : common).add(w.toLowerCase());
    }
}
for (const f of ['index.verb', 'index.adj', 'index.adv']) for (const l of lines(f)) other.add(l.split(' ')[0]);

// WordNet lists oddities like "a", "in" and "he" as nouns (vitamin A, inch, helium).
const FUNCTION_WORDS = new Set('a an the and or but if of to in on at by for from with as is am are was were be been do does did i me my we us our you your he him his she her it its they them their this that these those not no so very too can will would could should'.split(' '));
const IRREGULAR = { children: 'child', people: 'person', men: 'man', women: 'woman', mice: 'mouse', feet: 'foot', teeth: 'tooth', geese: 'goose', knives: 'knife', leaves: 'leaf', wolves: 'wolf' };

const singulars = w => [w, IRREGULAR[w], w.replace(/s$/, ''), w.replace(/es$/, ''), w.replace(/ies$/, 'y')].filter(Boolean);

function classify(raw) {
    const text = String(raw || '').trim().slice(0, 60);
    const words = text.toLowerCase().split(/\s+/);
    const key = words.join('_');
    if (!key) return 'noun';
    if (FUNCTION_WORDS.has(key)) return 'other';
    const forms = singulars(key);
    if (forms.some(w => common.has(w))) return 'noun';
    if (forms.some(w => proper.has(w))) return 'proper';
    if (words.length > 1) {
        if (text.split(/\s+/).every(w => /^[A-Z]/.test(w))) return 'proper';
        return classify(words[words.length - 1]); // "red balloon" is judged by "balloon"
    }
    const stems = [key, key.replace(/(ed|ly|er|est)$/, ''), key.replace(/(d|r|st)$/, ''), key.replace(/ily$/, 'y')];
    return stems.some(w => other.has(w)) ? 'other' : 'unknown';
}

module.exports = classify;
