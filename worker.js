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
    const mode = (urlObj.searchParams.get("mode") || "web").trim(); // "web" ou "local"
    let targetUrl = (urlObj.searchParams.get("url") || "").trim();
    const businessName = (urlObj.searchParams.get("biz") || "").trim();
    const city = (urlObj.searchParams.get("city") || "").trim();

    if (mode === "local" && !businessName) {
      return new Response(JSON.stringify({ error: "Entrez le nom de votre entreprise pour analyser votre fiche Google." }), {
        status: 400,
        headers: corsHeaders
      });
    }

    if (mode === "web" && !targetUrl) {
      return new Response(JSON.stringify({ error: "Entrez l'adresse de votre site web (ou basculez sur l'onglet « Pas de site web »)." }), {
        status: 400,
        headers: corsHeaders
      });
    }

    // --- 1. AUDIT FICHE GOOGLE PLACES EN DIRECT (si biz fourni + clé API présente) ---
    let gbpData = null;
    if (businessName && env.GOOGLE_PLACES_API_KEY) {
      try {
        const textQuery = city ? `${businessName} ${city}` : businessName;
        const placesRes = await fetch("https://places.googleapis.com/v1/places:searchText", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": env.GOOGLE_PLACES_API_KEY,
            "X-Goog-FieldMask": "places.displayName,places.formattedAddress,places.rating,places.userRatingCount,places.websiteUri,places.nationalPhoneNumber,places.regularOpeningHours,places.photos,places.googleMapsUri"
          },
          body: JSON.stringify({ textQuery, languageCode: "fr", maxResultCount: 1 })
        });

        if (placesRes.ok) {
          const pJson = await placesRes.json();
          if (pJson.places && pJson.places.length > 0) {
            gbpData = pJson.places[0];
          }
        }
      } catch (_) {
        gbpData = null;
      }
    }

    // --- MODE B : ENTREPRISE SANS SITE WEB (FICHE GOOGLE & RÉSEAUX SOCIAUX) ---
    if (mode === "local") {
      const strengths = [];
      const gaps = [];

      // Pilier 1 : Présence & Réputation Google Local
      let localScore = 15;
      if (gbpData) {
        const foundName = gbpData.displayName?.text || businessName;
        strengths.push(`Fiche Google Entreprise active détectée : « ${foundName} ».`);
        localScore += 25;

        const rating = gbpData.rating || 0;
        const count = gbpData.userRatingCount || 0;

        if (rating >= 4.5 && count >= 15) {
          strengths.push(`Excellente réputation locale : ${rating}/5 (${count} avis clients).`);
          localScore += 30;
        } else if (count > 0) {
          gaps.push(`Note de ${rating}/5 avec seulement ${count} avis : visez au moins 20 avis récents pour dominer le pack local Google.`);
          localScore += 15;
        } else {
          gaps.push("Aucun avis client détecté sur votre fiche Google : les prospects choisissent vos concurrents mieux notés.");
        }

        const photoCount = gbpData.photos ? gbpData.photos.length : 0;
        if (photoCount >= 8) {
          strengths.push("Fiche visuelle bien alimentée avec plusieurs photos.");
          localScore += 15;
        } else {
          gaps.push("Manque de photos récentes et de vidéos immersives sur votre fiche Google.");
        }

        if (gbpData.regularOpeningHours && gbpData.nationalPhoneNumber) {
          strengths.push("Coordonnées et heures d'ouverture renseignées sur Google Maps.");
          localScore += 15;
        } else {
          gaps.push("Horaires ou numéro de téléphone incomplets sur votre fiche Google.");
        }
      } else {
        gaps.push("Fiche Google Entreprise introuvable ou non revendiquée sous ce nom : vous êtes quasi invisible sur Google Maps.");
      }

      // Pilier 2 : Visibilité GEO (ChatGPT, Gemini, Perplexity) sans site web
      const geoScore = gbpData && (gbpData.userRatingCount || 0) >= 10 ? 25 : 10;
      gaps.push("Sans site web ni données structurées Schema.org / llms.txt, ChatGPT et les moteurs IA ne peuvent pas lire vos offres ni vous recommander en priorité.");

      // Pilier 3 : Parcours & Conversion (dépendance aux réseaux sociaux)
      const hasLinkedSite = Boolean(gbpData?.websiteUri);
      const convScore = hasLinkedSite ? 35 : 15;
      if (!hasLinkedSite) {
        gaps.push("Aucun lien web relié à votre fiche Google : vous dépendez à 100 % des algorithmes Facebook/Instagram et perdez les clients qui cherchent sur Google.");
      }
      gaps.push("Absence de tunnel de réservation automatique 24h/24 (vos prospects doivent vous écrire en messagerie et attendent une réponse).");

      const globalScore = Math.round(localScore * 0.45 + geoScore * 0.30 + convScore * 0.25);

      return new Response(JSON.stringify({
        ok: true,
        mode: "local",
        businessName: gbpData?.displayName?.text || businessName,
        globalScore,
        seoScore: Math.min(100, localScore),
        geoScore,
        convScore,
        strengths: strengths.length ? strengths : ["Présence sociale active : excellente base pour bâtir votre vitrine centrale."],
        gaps
      }), { headers: corsHeaders });
    }

    // --- MODE A : ENTREPRISE AVEC SITE WEB (SCAN HTML + SEO + GEO + GOOGLE PLACES) ---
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
    let html = "";
    let fetchOk = false;
    let isHttps = parsedUrl.protocol === "https:";
    let hasLlmsTxt = false;

    try {
      const [pageRes, llmsRes] = await Promise.allSettled([
        fetch(targetUrl, {
          headers: { "User-Agent": "Mozilla/5.0 (compatible; PublicationWebAuditBot/2.0; +https://www.publication-web.com)" },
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
    } catch (_) {
      fetchOk = false;
    }

    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const titleText = titleMatch ? titleMatch[1].trim() : "";
    const hasTitle = titleText.length >= 10;

    const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)
                   || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);
    const hasMetaDesc = descMatch && descMatch[1].trim().length >= 30;

    const hasH1 = /<h1[\s>]/i.test(html);
    const hasViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
    const hasSchemaJsonLd = /<script[^>]+type=["']application\/ld\+json["'][^>]*>/i.test(html);
    const hasLocalBusinessSchema = /LocalBusiness|Organization|ProfessionalService|Store|MedicalBusiness/i.test(html);
    const hasOpenGraph = /<meta[^>]+property=["']og:title["']/i.test(html);
    const hasCtaBooking = /calendly|rendez-vous|booking|acuity|tidio|whatsapp|tel:|mailto:|contact/i.test(html);
    const hasSocialProof = /google\.com\/maps|g\.page|trustpilot|facebook\.com|instagram\.com|youtube\.com|linkedin\.com/i.test(html);

    let seoRaw = 0;
    if (isHttps) seoRaw += 20;
    if (hasTitle) seoRaw += 25;
    if (hasMetaDesc) seoRaw += 20;
    if (hasH1) seoRaw += 15;
    if (hasViewport) seoRaw += 20;
    if (gbpData) seoRaw = Math.min(100, seoRaw + 10);

    let geoScore = 10;
    if (hasSchemaJsonLd) geoScore += 30;
    if (hasLocalBusinessSchema) geoScore += 25;
    if (hasLlmsTxt) geoScore += 25;
    if (hasOpenGraph) geoScore += 10;
    geoScore = Math.min(100, geoScore);

    let convScore = 15;
    if (hasCtaBooking) convScore += 35;
    if (hasSocialProof) convScore += 25;
    if (hasViewport) convScore += 15;
    convScore = Math.min(100, convScore);

    const globalScore = fetchOk
      ? Math.round(seoRaw * 0.35 + geoScore * 0.40 + convScore * 0.25)
      : 15;

    const strengths = [];
    const gaps = [];

    if (isHttps) strengths.push("Connexion sécurisée HTTPS active.");
    else gaps.push("Certificat HTTPS manquant : votre site est pénalisé par Google.");

    if (hasTitle && hasMetaDesc) strengths.push(`Balises SEO détectées (« ${titleText.slice(0, 45)}${titleText.length > 45 ? "..." : ""} »).`);
    else gaps.push("Balise Titre ou Meta-Description manquante ou incomplète.");

    if (gbpData) {
      strengths.push(`Fiche Google associée détectée (${gbpData.rating || "N/A"}/5, ${gbpData.userRatingCount || 0} avis).`);
    }

    if (hasSchemaJsonLd && hasLocalBusinessSchema) {
      strengths.push("Données structurées Schema.org détectées : ChatGPT et Gemini identifient votre entité.");
    } else {
      gaps.push("Données structurées Schema.org (JSON-LD) absentes : ChatGPT et Gemini peinent à recommander votre entreprise.");
    }

    if (hasLlmsTxt) {
      strengths.push("Fichier /llms.txt présent : visibilité optimisée pour les moteurs IA.");
    } else {
      gaps.push("Fichier /llms.txt absent : vos concurrents optimisés GEO captent les réponses IA.");
    }

    if (hasCtaBooking) {
      strengths.push("Appel à l'action ou prise de rendez-vous repérée sur la page.");
    } else {
      gaps.push("Aucun tunnel de prise de rendez-vous immédiat détecté sur le site.");
    }

    return new Response(JSON.stringify({
      ok: true,
      mode: "web",
      businessName: gbpData?.displayName?.text || businessName || parsedUrl.hostname,
      globalScore,
      seoScore: seoRaw,
      geoScore,
      convScore,
      strengths,
      gaps
    }), { headers: corsHeaders });
  }
};
