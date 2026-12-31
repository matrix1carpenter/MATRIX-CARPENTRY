export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/admin/login') {
      if (request.method !== 'POST') {
        return Response.json({ error: 'Method not allowed' }, { status: 405 });
      }

      const secret = String(env.ADMIN_PASSCODE || '').trim();
      if (!secret) {
        return Response.json(
          { error: 'ADMIN_PASSCODE secret is not configured in Cloudflare' },
          { status: 500 }
        );
      }

      const body = await request.json().catch(() => ({}));
      const passcode = String(body.passcode || '').trim();

      if (!passcode || passcode !== secret) {
        return Response.json(
          { error: 'Incorrect password. Try again.' },
          { status: 401 }
        );
      }

      return Response.json({ ok: true });
    }

    if (url.pathname === '/api/quotes') {
      if (request.method === 'GET') {
        const { results } = await env.DB.prepare(
          'SELECT * FROM quotes ORDER BY created_at DESC'
        ).all();

        const formatted = (results || []).map((row) => ({
          id: row.id,
          createdAt: row.created_at,
          clientType: row.client_type,
          name: row.name,
          phone: row.phone,
          email: row.email,
          address: row.address,
          services: row.services,
          description: row.description
        }));

        return Response.json({ quotes: formatted });
      }

      if (request.method === 'POST') {
        const body = await request.json();
        const id = 'q-' + Date.now();
        const createdAt = new Date().toLocaleString('en-AU');

        await env.DB.prepare(
          `INSERT INTO quotes (id, created_at, client_type, name, phone, email, address, services, description)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            id,
            createdAt,
            String(body.clientType || 'Homeowner'),
            String(body.name || '').trim(),
            String(body.phone || '').trim(),
            String(body.email || '').trim(),
            String(body.address || '').trim(),
            String(body.services || '').trim(),
            String(body.description || '').trim()
          )
          .run();

        return Response.json({
          ok: true,
          quote: {
            id,
            createdAt,
            clientType: body.clientType || 'Homeowner',
            name: body.name,
            phone: body.phone,
            email: body.email,
            address: body.address,
            services: body.services,
            description: body.description
          }
        }, { status: 201 });
      }

      if (request.method === 'DELETE') {
        const id = url.searchParams.get('id');
        if (!id) {
          return Response.json({ error: 'Missing quote id' }, { status: 400 });
        }
        await env.DB.prepare('DELETE FROM quotes WHERE id = ?').bind(id).run();
        return Response.json({ ok: true });
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not found', { status: 404 });
  }
};
