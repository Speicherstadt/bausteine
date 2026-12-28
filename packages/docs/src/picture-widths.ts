type Size = { width: number; height: number };

/** Ein Handybild ist deutlich höher als breit; ein langer Desktop-Screenshot ist es nur etwas */
const isPhone = ({ width, height }: Size) => height > width * 1.5;

/** Wie breit ein Bild höchstens dasteht, nach dem CSS in styles/showcase.css */
export const sizesFor = (image: Size, wide: boolean) => {
  if (isPhone(image)) return "(min-width: 30rem) 21.2rem, 90vw";
  // Das Bild oben und das große darunter gehen über die ganze Breite
  const widest = wide ? "90rem" : "50rem";
  return `(min-width: 60em) ${widest}, 100vw`;
};

/** In welchen Breiten es das Bild gibt, nie breiter als das Original */
export const widthsFor = (image: Size) => (isPhone(image) ? [390, image.width] : [720, 1080, image.width]).filter((width) => width <= image.width);
