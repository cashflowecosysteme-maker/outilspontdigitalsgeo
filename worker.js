export default {
  async fetch(request, env) {
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Content-Type": "application/json; charset=utf-8"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    const urlObj = new URL(request.url);
    let targetUrl = (urlObj.searchParams.get("url") || "").trim();
    const businessName = (urlObj.searchParams.get("biz") || "").trim();

    if (!targetUrl) {
      return new Response(JSON.stringify({ error: "Veuillez entrer une adresse de site web (URL)." }), {
        status: 400,
        headers: corsHeaders
      });
    }

    if (!/^https?:\/\//i.test(targetUrl)) {
      targetUrl = "https://" + targetUrl;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(targetUrl);
    } catch {
      return new Response(JSON.stringify({ error: "Format d'URL invalide." }), {
        status: 400,
        headers: corsHeaders
      });
    }

    const origin = parsedUrl.origin;

    // 1. Scan HTML réel du site cible + vérification llms.txt (GEO / ChatGPT)
    let html = "";
    let fetchOk = false;
    let isHttps = parsedUrl.protocol === "https:";
    let hasLlmsTxt = false;

    try {
      const [pageRes, llmsRes] = await Promise.allSettled([
        fetch(targetUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; PublicationWebAuditBot/2.0; +https://www.publication-web.com)"
          },
          cf: { cacheTtl: 300 }
        }),
        fetch(origin + "/llms.txt", {
          headers: { "User-Agent": "PublicationWebAuditBot/2.0" },
          cf: { cacheTtl: 300 }
        })
      ]);

      if (pageRes.status === "fulfilled" && pageRes.value.ok) {
        fetchOk = true;
        isHttps = pageRes.value.url.startsWith("https://");
        html = await pageRes.value.text();
      }

      if (llmsRes.status === "fulfilled" && llmsRes.value.ok) {
        const llmsText = await llmsRes.value.text();
        if (llmsText.length > 40 && !llmsText.trim().startsWith("<!DOCTYPE")) {
          hasLlmsTxt = true;
        }
      }
    } catch (e) {
      fetchOk = false;
    }

    // 2. Analyse SEO & GEO (Visibilité ChatGPT / Moteurs IA)
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const titleText = titleMatch ? titleMatch[1].trim() : "";
    const hasTitle = titleText.length >= 10;

    const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)
                   || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);
    const hasMetaDesc = descMatch && descMatch[1].trim().length >= 30;

    const hasH1 = /<h1[\s>]/i.test(html);
    const hasViewport = /<meta[^>]+name=["']viewport["']/i.test(html);

    // Signaux GEO (Generative Engine Optimization pour ChatGPT, Gemini, Perplexity)
    const hasSchemaJsonLd = /<script[^>]+type=["']application\/ld\+json["'][^>]*>/i.test(html);
    const hasLocalBusinessSchema = /LocalBusiness|Organization|ProfessionalService|Store|MedicalBusiness/i.test(html);
    const hasOpenGraph = /<meta[^>]+property=["']og:title["']/i.test(html);

    // Signaux de conversion & parcours client
    const hasCtaBooking = /calendly|rendez-vous|booking|acuity|tidio|whatsapp|tel:|mailto:|contact/i.test(html);
    const hasSocialProof = /google\.com\/maps|g\.page|trustpilot|facebook\.com|instagram\.com|youtube\.com|linkedin\.com/i.test(html);

    // 3. Score Google PageSpeed Insights (optionnel rapide, fallback propre si timeout)
    let mobilePerf = null;
    let googleSeo = null;
    try {
      const apiKeyParam = env.PAGESPEED_API_KEY ? `&key=${env.PAGESPEED_API_KEY}` : "";
      const psiUrl = `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(targetUrl)}&strategy=mobile&category=performance&category=seo${apiKeyParam}`;
      const psiRes = await fetch(psiUrl, { cf: { cacheTtl: 600 } });
      if (psiRes.ok) {
        const psiData = await psiRes.json();
        const cats = psiData?.lighthouseResult?.categories;
        if (cats?.performance?.score != null) mobilePerf = Math.round(cats.performance.score * 100);
        if (cats?.seo?.score != null) googleSeo = Math.round(cats.seo.score * 100);
      }
    } catch (_) {
      // Continue avec l'analyse HTML directe
    }

    // 4. Calcul des 3 piliers sur 100
    // Pilier A : SEO & Technique (35 pts -> ramené sur 100)
    let seoRaw = 0;
    if (isHttps) seoRaw += 20;
    if (hasTitle) seoRaw += 25;
    if (hasMetaDesc) seoRaw += 20;
    if (hasH1) seoRaw += 15;
    if (hasViewport) seoRaw += 20;
    const seoScore = googleSeo !== null ? Math.round((seoRaw + googleSeo) / 2) : seoRaw;

    // Pilier B : GEO & Visibilité IA / ChatGPT (100 pts)
    let geoScore = 10; // Base si indexable
    if (hasSchemaJsonLd) geoScore += 30;
    if (hasLocalBusinessSchema) geoScore += 25;
    if (hasLlmsTxt) geoScore += 25;
    if (hasOpenGraph) geoScore += 10;
    geoScore = Math.min(100, geoScore);

    // Pilier C : Conversion & Parcours Client (100 pts)
    let convScore = 15;
    if (hasCtaBooking) convScore += 35;
    if (hasSocialProof) convScore += 25;
    if (mobilePerf !== null) {
      convScore += Math.round(mobilePerf * 0.25);
    } else if (hasViewport) {
      convScore += 15;
    }
    convScore = Math.min(100, convScore);

    const globalScore = fetchOk
      ? Math.round(seoScore * 0.35 + geoScore * 0.40 + convScore * 0.25)
      : 15;

    // Génération des forces et failles réelles détectées
    const strengths = [];
    const gaps = [];

    if (isHttps) strengths.push("Connexion sécurisée HTTPS active (indispensable pour la confiance Google et IA).");
    else gaps.push("Absence de certificat HTTPS valide : votre site est pénalisé par Google et les navigateurs.");

    if (hasTitle && hasMetaDesc) strengths.push(`Balises SEO détectées (« ${titleText.slice(0, 48)}${titleText.length > 48 ? "..." : ""} »).`);
    else gaps.push("Balise Titre ou Meta-Description manquante ou trop courte pour capter les clics sur Google.");

    if (hasSchemaJsonLd && hasLocalBusinessSchema) {
      strengths.push("Données structurées Schema.org détectées : les IA (ChatGPT, Gemini) identifient votre entité.");
    } else {
      gaps.push("Aucune donnée structurée Schema.org (JSON-LD) complète : ChatGPT et Gemini ont du mal à vous recommander en priorité.");
    }

    if (hasLlmsTxt) {
      strengths.push("Fichier /llms.txt présent : votre site parle directement le langage des moteurs IA.");
    } else {
      gaps.push("Fichier /llms.txt absent : vos concurrents optimisés GEO captent les recommandations IA à votre place.");
    }

    if (hasCtaBooking) {
      strengths.push("Tunnel de contact ou prise de rendez-vous directe repérée sur la page.");
    } else {
      gaps.push("Aucun tunnel de prise de rendez-vous immédiat détecté : vos visiteurs repartent sans laisser de trace.");
    }

    if (mobilePerf !== null) {
      if (mobilePerf >= 70) strengths.push(`Performance mobile Google mesurée à ${mobilePerf}/100.`);
      else gaps.push(`Vitesse mobile lente (${mobilePerf}/100 sur Google PageSpeed) : perte estimée de plus de 40 % des visiteurs sur cellulaire.`);
    }

    return new Response(JSON.stringify({
      ok: true,
      url: targetUrl,
      businessName: businessName || parsedUrl.hostname,
      fetchOk,
      globalScore,
      seoScore,
      geoScore,
      convScore,
      mobilePerf,
      details: {
        title: titleText,
        isHttps,
        hasSchemaJsonLd,
        hasLocalBusinessSchema,
        hasLlmsTxt,
        hasCtaBooking
      },
      strengths,
      gaps
    }), { headers: corsHeaders });
  }
};
