// What to look for through the year. `from`/`to` are month-day and limit which photos count, in any year.
// People searches only use faces named in Immich. Scenery searches only use photos without people.
export const months = {
  1: { from: '12-20', to: '03-10', people: ['person playing outside in the snow', 'bundled up in winter coats and hats', 'cozy at home by the fireplace'], scenery: ['snow covered trees', 'snowy mountains', 'frosty winter morning', 'colorful winter sunset sky'] },
  2: { from: '01-10', to: '03-15', people: ['couple smiling together', 'family hugging', 'person playing outside in the snow'], scenery: ['colorful winter sunset sky', 'snow covered trees', 'mountains in winter'] },
  3: { from: '02-25', to: '05-01', people: ['family outside on a sunny spring day', 'child playing in the yard'], scenery: ['spring flowers', 'blossoming trees', 'sunrise over mountains'] },
  4: { from: '03-15', to: '05-15', people: ['Easter egg hunt', 'family outside on a sunny spring day', 'person with flowers'], scenery: ['spring flowers', 'blossoming trees', 'green hills'] },
  5: { from: '04-15', to: '06-15', people: ['mother and child', 'family hiking in the woods', 'garden'], scenery: ['green mountains', 'garden in bloom', 'river in the forest'] },
  6: { from: '05-20', to: '07-20', people: ['father and child', 'family at the lake', 'family hiking in the woods'], scenery: ['lake with mountains', 'waterfall', 'summer sunset sky'] },
  7: { from: '06-10', to: '08-31', people: ['family at the beach', 'swimming', 'watching fireworks'], scenery: ['fireworks in the night sky', 'beach and ocean', 'summer sunset sky'] },
  8: { from: '06-10', to: '09-10', people: ['family vacation', 'family at the beach', 'boat ride'], scenery: ['sunset over water', 'beach and ocean', 'mountain view'] },
  9: { from: '08-20', to: '10-20', people: ['first day of school', 'family hiking in the woods', 'apple picking'], scenery: ['mountain view', 'golden light through trees', 'sunset sky'] },
  10: { from: '09-25', to: '11-10', people: ['Halloween costume', 'pumpkin patch', 'child playing in fall leaves'], scenery: ['colorful autumn leaves', 'mountains in fall color', 'misty forest'] },
  11: { from: '10-20', to: '12-01', people: ['Thanksgiving dinner with family', 'child playing in fall leaves', 'family sitting around the table'], scenery: ['foggy morning', 'late autumn forest', 'sunset sky behind bare trees'] },
  12: { from: '12-01', to: '01-03', people: ['family in front of the Christmas tree', 'opening Christmas presents', 'Santa hat', 'Christmas sweater'], scenery: ['Christmas tree with lights', 'Christmas lights at night', 'snow covered trees', 'colorful winter sunset sky'], sceneryFrom: '11-25', sceneryTo: '03-10' },
};
