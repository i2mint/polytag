/** Sample datasets: the same few recipes in the shapes people already have. Fixtures of the playground, no private data. */

export interface Sample {
  readonly id: string;
  readonly label: string;
  readonly filename: string;
  readonly text: string;
}

export const SAMPLES: readonly Sample[] = [
  {
    id: 'tags-json',
    label: 'Recipes with tags (JSON, the familiar shape)',
    filename: 'recipes.json',
    text: JSON.stringify(
      [
        { id: 'carbonara', tags: ['italian', 'quick'] },
        { id: 'margherita', tags: ['italian', 'vegetarian'] },
        { id: 'salad', tags: ['vegetarian', 'quick'] },
        { id: 'ramen', tags: ['quick'] },
        { id: 'notes', tags: [] },
      ],
      null,
      2,
    ),
  },
  {
    id: 'members-yaml',
    label: 'The same, as groups listing their members (YAML)',
    filename: 'recipes.yaml',
    text: `food:\n  - italian\n  - vegetarian\n  - ramen\nitalian:\n  - carbonara\n  - margherita\nvegetarian:\n  - margherita\n  - salad\nquick:\n  - carbonara\n  - salad\n  - ramen\n`,
  },
  {
    id: 'members-json',
    label: 'A polyhierarchy: a group inside two groups (JSON)',
    filename: 'groups.json',
    text: JSON.stringify({ food: ['italian', 'vegetarian', 'ramen'], quick: ['italian', 'salad', 'ramen'], italian: ['carbonara', 'margherita'], vegetarian: ['margherita', 'salad'] }, null, 2),
  },
  {
    id: 'tags-csv',
    label: 'A spreadsheet with a tags column (CSV)',
    filename: 'recipes.csv',
    text: `id,tags\ncarbonara,italian;quick\nmargherita,italian;vegetarian\nsalad,vegetarian;quick\nramen,quick\nnotes,\n`,
  },
];
