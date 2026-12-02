import { describe, expect, it } from 'vitest';
import { romanize } from '../src/romanize';

describe('romanize', () => {
  it.each([
    ['सबसे बड़ा ग्रह कौन सा है?', 'Sabse bada grah kaun sa hai?'],
    ['बृहस्पति', 'Brihaspati'],
    ['हिंदी', 'Hindi'],
    ['समझ', 'Samajh'],
    ['कमरा', 'Kamra'],
    ['मुझे पानी चाहिए', 'Mujhe paani chaahie'],
    ['ज़मीन', 'Zameen'],
    ['१२ बच्चे', '12 bachche'],
  ])('%s -> %s', (hi, rom) => expect(romanize(hi)).toBe(rom));

  it('turns danda into a full stop and capitalizes sentences', () => {
    expect(romanize('आज हम सीखेंगे। ठीक है?')).toBe('Aaj ham seekhenge. Theek hai?');
  });

  it('leaves English untouched', () => {
    expect(romanize('Jupiter है')).toBe('Jupiter hai');
  });
});
