const message = '現在準備中です。時間をおいて再度お試しください。';

export default {
  fetch(): Response {
    return new Response(message, {
      status: 503,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  },
};
