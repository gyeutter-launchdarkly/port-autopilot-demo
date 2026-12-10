// Current pricing: a flat 5% service fee.
export function quote(cart) {
  const subtotal = cart.items.reduce((sum, i) => sum + i.price * i.qty, 0);
  const fee = Math.round(subtotal * 0.05);
  return { subtotal, fee, total: subtotal + fee, pricing: 'flat' };
}
