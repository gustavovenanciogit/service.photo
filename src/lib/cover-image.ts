/**
 * Capa de evento (navegador): reduz para até 2000 px e converte em JPG (o servidor aceita até 2400 px e 3 MB).
 * Usada na capa dos eventos da Venart e dos eventos em outras plataformas (Cartão Digital).
 */
export async function coverJpeg(file: File) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    const x = c.getContext('2d')!;
    x.imageSmoothingQuality = 'high';
    x.drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Falha ao preparar a capa.'))), 'image/jpeg', 0.86));
  } finally {
    bmp.close();
  }
}
