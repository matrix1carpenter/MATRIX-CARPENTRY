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

    if (url.pathname.startsWith('/api/media/')) {
      if (!env.GALLERY_BUCKET) {
        return Response.json({ error: 'GALLERY_BUCKET binding missing' }, { status: 500 });
      }
      const key = decodeURIComponent(url.pathname.replace('/api/media/', ''));
      const obj = await env.GALLERY_BUCKET.get(key);
      if (!obj) {
        return new Response('Not found', { status: 404 });
      }
      const headers = new Headers();
      obj.writeHttpMetadata(headers);
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      return new Response(obj.body, { headers });
    }

    if (url.pathname === '/api/projects') {
      if (request.method === 'GET') {
        const { results } = await env.DB.prepare(
          'SELECT * FROM projects ORDER BY created_at DESC'
        ).all();

        const projects = (results || []).map((row) => {
          let images = [];
          try {
            images = JSON.parse(row.images_json || '[]');
          } catch (_) {
            images = [];
          }
          return {
            id: row.id,
            title: row.title,
            place: row.place,
            category: row.category,
            description: row.description,
            images
          };
        });

        return Response.json({ projects });
      }

      if (request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const id = 'proj-' + Date.now();
        const createdAt = new Date().toISOString();
        const rawImages = Array.isArray(body.images) ? body.images : [];
        const savedUrls = [];

        for (let i = 0; i < rawImages.length; i++) {
          const item = rawImages[i];
          if (typeof item === 'string' && item.startsWith('data:')) {
            if (!env.GALLERY_BUCKET) continue;
            const match = item.match(/^data:([^;]+);base64,(.+)$/);
            if (!match) continue;
            const mimeType = match[1];
            const ext = mimeType.includes('png') ? 'png' : 'jpg';
            const binary = atob(match[2]);
            const bytes = new Uint8Array(binary.length);
            for (let j = 0; j < binary.length; j++) {
              bytes[j] = binary.charCodeAt(j);
            }
            const key = `${id}-${i}.${ext}`;
            await env.GALLERY_BUCKET.put(key, bytes, {
              httpMetadata: { contentType: mimeType }
            });
            savedUrls.push(`/api/media/${encodeURIComponent(key)}`);
          } else if (typeof item === 'string' && item.trim()) {
            savedUrls.push(item.trim());
          }
        }

        const title = String(body.title || '').trim();
        const place = String(body.place || '').trim();
        const category = String(body.category || 'Carpentry').trim();
        const description = String(body.description || '').trim();

        await env.DB.prepare(
          `INSERT INTO projects (id, title, place, category, description, images_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(id, title, place, category, description, JSON.stringify(savedUrls), createdAt)
          .run();

        return Response.json(
          {
            ok: true,
            project: { id, title, place, category, description, images: savedUrls }
          },
          { status: 201 }
        );
      }

      if (request.method === 'DELETE') {
        const id = url.searchParams.get('id');
        if (!id) {
          return Response.json({ error: 'Missing project id' }, { status: 400 });
        }

        const row = await env.DB.prepare(
          'SELECT images_json FROM projects WHERE id = ?'
        )
          .bind(id)
          .first();

        if (row && row.images_json && env.GALLERY_BUCKET) {
          let imgs = [];
          try {
            imgs = JSON.parse(row.images_json || '[]');
          } catch (_) {
            imgs = [];
          }
          for (const imgUrl of imgs) {
            if (typeof imgUrl === 'string' && imgUrl.startsWith('/api/media/')) {
              const key = decodeURIComponent(imgUrl.replace('/api/media/', ''));
              await env.GALLERY_BUCKET.delete(key);
            }
          }
        }

        await env.DB.prepare('DELETE FROM projects WHERE id = ?').bind(id).run();
        return Response.json({ ok: true });
      }

      return Response.json({ error: 'Method not allowed' }, { status: 405 });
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
        const body = await request.json().catch(() => ({}));
        const id = 'q-' + Date.now();
        const createdAt = new Date().toLocaleString('en-AU');
        const clientType = String(body.clientType || 'Homeowner');
        const name = String(body.name || '').trim();
        const phone = String(body.phone || '').trim();
        const email = String(body.email || '').trim();
        const address = String(body.address || '').trim();
        const services = String(body.services || '').trim();
        const description = String(body.description || '').trim();

        await env.DB.prepare(
          `INSERT INTO quotes (id, created_at, client_type, name, phone, email, address, services, description)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(id, createdAt, clientType, name, phone, email, address, services, description)
          .run();

        return Response.json(
          {
            ok: true,
            quote: { id, createdAt, clientType, name, phone, email, address, services, description }
          },
          { status: 201 }
        );
      }

      if (request.method === 'DELETE') {
        const id = url.searchParams.get('id');
        if (!id) {
          return Response.json({ error: 'Missing quote id' }, { status: 400 });
        }
        await env.DB.prepare('DELETE FROM quotes WHERE id = ?').bind(id).run();
        return Response.json({ ok: true });
      }

      return Response.json({ error: 'Method not allowed' }, { status: 405 });
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not found', { status: 404 });
  }
};
