export const streamResponse = (stream, response, onError) => {
  if (response.destroyed) {
    stream.destroy();
    return;
  }

  response.once('close', () => {
    if (!response.writableFinished) stream.destroy();
  });
  stream.once('error', onError);
  stream.pipe(response);
};
