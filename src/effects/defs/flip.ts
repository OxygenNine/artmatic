import type { ParamDef } from '../types';

export const id = 'flip';
export const nameKey = 'fx.flip';
export const params: ParamDef[] = [
  {
    key: 'axis',
    labelKey: 'fx.flip.axis',
    type: 'select',
    defaultValue: 'horizontal',
    options: [
      { labelKey: 'fx.flip.axisH', value: 'horizontal' },
      { labelKey: 'fx.flip.axisV', value: 'vertical' },
    ],
  },
];
