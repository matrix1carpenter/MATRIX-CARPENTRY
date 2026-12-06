export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Server-side admin passcode check using the ADMIN_PASSCODE Worker secret
    if (url.pathname === '/api/admin/login') {
      if (request.method !== 'POST') {
        return new Response('Method not allowed', { status: 405 });
      }
      if (!env.ADMIN_PASSCODE) {
        return Response.json({ error: 'Missing ADMIN_PASSCODE secret' }, { status: 500 });
      }

      const body = await request.json().catch(() => ({}));
      const provided = String(body.passcode || '').trim();
      if (!provided || provided !== String(env.ADMIN_PASSCODE).trim()) {
        return Response.json({ ok: false, error: 'Invalid passcode' }, { status: 401 });
      }

      return Response.json({ ok: true });
    }

    // Serve uploaded gallery images from R2 without needing a public bucket URL
    if (url.pathname.startsWith('/api/media/')) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method not allowed', { status: 405 });
      }
      if (!env.GALLERY_BUCKET) {
        return Response.json({ error: 'Missing GALLERY_BUCKET binding' }, { status: 500 });
      }

      const rawKey = url.pathname.slice('/api/media/'.length);
      const key = decodeURIComponent(rawKey);
      if (!key || key.includes('..')) {
        return new Response('Invalid media key', { status: 400 });
      }

      const object = await env.GALLERY_BUCKET.get(key);
      if (!object) {
        return new Response('Not found', { status: 404 });
      }

      const headers = new Headers();
      object.writeHttpMetadata(headers);
      headers.set('etag', object.httpEtag);
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');

      return new Response(request.method === 'HEAD' ? null : object.body, { headers });
    }

    // Gallery projects API (GET, POST, DELETE) backed by D1 + R2
    if (url.pathname === '/api/projects') {
      if (!env.DB) {
        return Response.json({ error: 'Missing DB binding' }, { status: 500 });
      }

      if (request.method === 'GET') {
        const { results } = await env.DB.prepare(
          'SELECT * FROM projects ORDER BY sort_order DESC, created_at DESC'
        ).all();

        const projects = (results || []).map((row) => {
          let images = [];
          try {
            const parsed = JSON.parse(row.images_json || '[]');
            if (Array.isArray(parsed)) images = parsed;
          } catch (_) {
            images = [];
          }

          return {
            id: row.id,
            title: row.title,
            place: row.place,
            category: row.category,
            description: row.description,
            images,
            createdAt: row.created_at
          };
        });

        return Response.json({ projects });
      }

      if (request.method === 'POST') {
        if (!env.GALLERY_BUCKET) {
          return Response.json({ error: 'Missing GALLERY_BUCKET binding' }, { status: 500 });
        }

        const body = await request.json();
        const title = String(body.title || '').trim();
        const place = String(body.place || '').trim();
        const category = String(body.category || 'Carpentry').trim();
        const description = String(body.description || '').trim();
        const rawImages = Array.isArray(body.images) ? body.images : [];

        if (!title || !place || !description) {
          return Response.json({ error: 'Missing required project fields' }, { status: 400 });
        }

        const nowMs = Date.now();
        const id = 'proj-' + nowMs;
        const createdAt = new Date(nowMs).toLocaleString('en-AU');
        const savedUrls = [];

        for (let i = 0; i < rawImages.length; i++) {
          const item = rawImages[i];
          if (typeof item === 'string' && item.startsWith('data:')) {
            const match = item.match(/^data:([^;]+);base64,(.+)$/);
            if (!match) continue;

            const mimeType = match[1].trim();
            const ext = mimeType.includes('png')
              ? 'png'
              : mimeType.includes('webp')
                ? 'webp'
                : 'jpg';

            const binaryStr = atob(match[2]);
            const bytes = new Uint8Array(binaryStr.length);
            for (let j = 0; j < binaryStr.length; j++) {
              bytes[j] = binaryStr.charCodeAt(j);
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

        await env.DB.prepare(
          `INSERT INTO projects (id, title, place, category, description, images_json, created_at, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            id,
            title,
            place,
            category,
            description,
            JSON.stringify(savedUrls),
            createdAt,
            nowMs
          )
          .run();

        return Response.json({
          ok: true,
          project: {
            id,
            title,
            place,
            category,
            description,
            images: savedUrls,
            createdAt
          }
        }, { status: 201 });
      }

      if (request.method === 'DELETE') {
        const id = url.searchParams.get('id');
        if (!id) {
          return Response.json({ error: 'Missing project id' }, { status: 400 });
        }

        const existing = await env.DB.prepare(
          'SELECT images_json FROM projects WHERE id = ?'
        ).bind(id).first();

        if (existing && existing.images_json && env.GALLERY_BUCKET) {
          try {
            const imgs = JSON.parse(existing.images_json || '[]');
            if (Array.isArray(imgs)) {
              for (const imgUrl of imgs) {
                if (typeof imgUrl === 'string' && imgUrl.startsWith('/api/media/')) {
                  const key = decodeURIComponent(imgUrl.replace('/api/media/', ''));
                  if (key && !key.includes('..')) {
                    await env.GALLERY_BUCKET.delete(key);
                  }
                }
              }
            }
          } catch (_) {
            // Ignore JSON parse issues during cleanup
          }
        }

        await env.DB.prepare('DELETE FROM projects WHERE id = ?').bind(id).run();
        return Response.json({ ok: true });
      }
    }

    // Quotes API (GET, POST, DELETE) backed by D1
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
