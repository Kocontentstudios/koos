/**
 * The eight product-video eval cases (rubric H20). The photos are not in
 * the repo: they live under the fixtures dir with a manifest of source URL,
 * licence and photographer (`fixtures/products/manifest.json`), and each
 * case names its file there.
 *
 * Briefs are short and owner-shaped: what an owner in a market would type,
 * with an action the CTA has to carry and no prices, so the plan's
 * "no invented facts" rule is tested on copy the model writes, not on facts
 * we handed it.
 */

export const EVAL_CATEGORIES = [
  "bottle or drink",
  "cosmetics jar",
  "sneaker",
  "phone accessory",
  "food plate",
  "garment",
  "jewellery",
  "packaged snack",
] as const;

export type EvalCategory = (typeof EVAL_CATEGORIES)[number];

export interface VideoEvalCase {
  /** Folder name under the run's output dir, and the photo's file stem. */
  id: string;
  category: EvalCategory;
  photo: string;
  brief: string;
  /** What the owner confirms for the end card (Addendum F); null is "none". */
  endCardContact: string | null;
}

export const VIDEO_EVAL_CASES: readonly VideoEvalCase[] = [
  {
    id: "drink-bottle",
    category: "bottle or drink",
    photo: "drink-bottle.jpg",
    brief:
      "Ice-cold mandarin and guava sodas, sold by the crate for parties. Order on WhatsApp.",
    endCardContact: "WhatsApp 0803 555 0142",
  },
  {
    id: "cosmetics-jar",
    category: "cosmetics jar",
    photo: "cosmetics-jar.jpg",
    brief:
      "Our activated charcoal face mask in a glass jar. Shop it on Instagram.",
    endCardContact: "@glowkitchen.ng",
  },
  {
    id: "sneaker",
    category: "sneaker",
    photo: "sneaker.jpg",
    brief: "Clean white sneakers, all sizes in stock. Visit our store today.",
    endCardContact: "kicksyard.ng",
  },
  {
    id: "phone-accessory",
    category: "phone accessory",
    photo: "phone-accessory.jpg",
    brief: "Pink pattern phone cases for every model. DM us to order.",
    endCardContact: "@casequeen",
  },
  {
    id: "food-plate",
    category: "food plate",
    photo: "food-plate.jpg",
    brief:
      "Weekend banana pancakes with butter and syrup. Book a table for brunch.",
    endCardContact: "Call 0809 111 2222",
  },
  {
    id: "garment",
    category: "garment",
    photo: "garment.jpg",
    brief: "Soft cotton tees in seven colours. Shop the new drop online.",
    endCardContact: "threadhouse.co",
  },
  {
    id: "jewellery",
    category: "jewellery",
    photo: "jewellery.jpg",
    brief: "Handmade engagement rings and bands. Book a fitting at our studio.",
    endCardContact: "hello@ringsmith.ng",
  },
  {
    id: "packaged-snack",
    category: "packaged snack",
    photo: "packaged-snack.jpg",
    brief: "Dark chocolate bars, wrapped fresh every week. Order a box today.",
    endCardContact: null,
  },
];
