export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      const row = await env.DB
        .prepare("SELECT COUNT(*) AS total FROM users")
        .first();

      return Response.json({
        ok: true,
        worker: "online",
        database: "connected",
        users: row?.total ?? 0
      });
    }

    if (url.pathname === "/") {
      return Response.json({
        name: "Cloudflare Multi-Account Worker",
        status: "running",
        health: "/health"
      });
    }

    return new Response("Not Found", { status: 404 });
  }
};
