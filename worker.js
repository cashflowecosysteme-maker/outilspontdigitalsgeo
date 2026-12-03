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
    const mode = (urlObj.searchParams.get("mode") || "web").trim();
    let targetUrl = (urlObj.searchParams.get("url") || "").trim();
    const businessName = (urlObj.searchParams.get("biz") || "").trim();
    const city = (urlObj.searchParams.get("city") || "").trim();
    let socialInput = (urlObj.searchParams.get("social") || "").trim();

    if (mode === "local" && !businessName) {
      return new Response(JSON.stringify({ error: "Entre le nom de ton entreprise pour lancer l'audit." }), {
        status: 400,
        headers: corsHeaders
      });
    }

    if (mode === "web" && !targetUrl) {
      return new Response(JSON.stringify({ error: "Entre l'adresse de ton site web (ou choisis l'onglet « Pas de site web »)." }), {
        status: 400,
        headers: corsHeaders
      });
    }

    // --- 1. AUDIT FICHE GOOGLE PLACES EN DIRECT (CIBLAGE QUÉBEC / CANADA + FILTRE ANTI-HOMONYME) ---
    let gbpData = null;
    if (businessName && env.GOOGLE_PLACES_API_KEY) {
      try {
        const textQuery = city ? `${businessName}, ${city}, Québec, Canada` : `${businessName}, Québec, Canada`;
        const placesRes = await fetch("https://places.googleapis.com/v1/places:searchText", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": env.GOOGLE_PLACES_API_KEY,
            "X-Goog-FieldMask": "places.displayName,places.formattedAddress,places.rating,places.userRatingCount,places.websiteUri,places.nationalPhoneNumber,places.regularOpeningHours,places.photos"
          },
          body: JSON.stringify({
            textQuery,
            languageCode: "fr",
            regionCode: "CA",
            maxResultCount: 3
          })
        });

        if (placesRes.ok) {
          const pJson = await placesRes.json();
          const candidates = pJson.places || [];

          const norm = (s) => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
          const bizTokens = norm(businessName).split(/\s+/).filter(w => w.length >= 3);
          const cityNorm = norm(city);

          for (const place of candidates) {
            const pName = norm(place.displayName?.text);
            const pAddr = norm(place.formattedAddress);

            if (cityNorm && !pAddr.includes(cityNorm) && !pAddr.includes("qc") && !pAddr.includes("quebec") && !pAddr.includes("canada")) {
              continue;
            }

            const matchedTokens = bizTokens.filter(t => pName.includes(t));
            const minRequired = bizTokens.length >= 2 ? 2 : 1;
            if (matchedTokens.length >= minRequired) {
              gbpData = place;
              break;
            }
          }
        }
      } catch (_) {
        gbpData = null;
      }
    }

    // --- 2. VÉRIFICATION RÉELLE DU LIEN FACEBOOK / INSTAGRAM / TIKTOK ---
    let socialChecked = false;
    let socialReachable = false;
    let socialPlatform = "";
    let cleanSocialUrl = "";

    if (socialInput) {
      socialChecked = true;
      if (socialInput.startsWith("@")) {
        cleanSocialUrl = "https://www.instagram.com/" + socialInput.slice(1);
        socialPlatform = "Instagram";
      } else {
        cleanSocialUrl = /^https?:\/\//i.test(socialInput) ? socialInput : "https://" + socialInput;
        if (/facebook\.com|fb\.com/i.test(cleanSocialUrl)) socialPlatform = "Facebook";
        else if (/instagram\.com/i.test(cleanSocialUrl)) socialPlatform = "Instagram";
        else if (/tiktok\.com/i.test(cleanSocialUrl)) socialPlatform = "TikTok";
        else if (/linkedin\.com/i.test(cleanSocialUrl)) socialPlatform = "LinkedIn";
        else socialPlatform = "Réseau social";
      }

      try {
        const socRes = await fetch(cleanSocialUrl, {
          headers: { "User-Agent": "Mozilla/5.0 (compatible; PublicationWebAuditBot/2.0)" },
          redirect: "follow"
        });
        if (socRes.status >= 200 && socRes.status < 400) {
          socialReachable = true;
        }
      } catch (_) {
        socialReachable = false;
      }
    }

    // --- MODE B : ENTREPRISE SANS SITE WEB (FICHE GOOGLE + RÉSEAUX SOCIAUX) ---
    if (mode === "local") {
      const strengths = [];
      const gaps = [];

      let localScore = 10;
      if (gbpData) {
        const foundName = gbpData.displayName?.text || businessName;
        strengths.push(`Fiche Google Entreprise vérifiée : « ${foundName} » (${gbpData.formattedAddress || city || "adresse active"}).`);
        localScore += 25;

        const rating = gbpData.rating || 0;
        const count = gbpData.userRatingCount || 0;
        if (rating >= 4.5 && count >= 15) {
          strengths.push(`Forte crédibilité Google : ${rating}/5 sur ${count} avis clients.`);
          localScore += 30;
        } else if (count > 0) {
          gaps.push(`Fiche Google à ${rating}/5 (${count} avis) : vise au moins 20 avis récents pour dominer les requêtes locales.`);
          localScore += 15;
        } else {
          gaps.push("0 avis client détecté sur ta fiche Google : frein majeur sur les requêtes locales.");
        }

        const photoCount = gbpData.photos ? gbpData.photos.length : 0;
        if (photoCount >= 6) {
          strengths.push("Présence visuelle active détectée sur Google Maps.");
          localScore += 15;
        } else {
          gaps.push("Peu de photos récentes sur ta fiche Google : tes concurrents captent plus de clics visuels.");
        }
      } else {
        gaps.push(`Aucune fiche Google Entreprise active trouvée pour « ${businessName} »${city ? ` à ${city}` : ""} : tu es invisible sur Google Maps.`);
      }

      let socialScore = 15;
      const displaySocial = cleanSocialUrl.replace(/^https?:\/\/(www\.)?/, "");
      if (socialChecked) {
        if (socialReachable) {
          strengths.push(`Page ${socialPlatform} vérifiée en direct (${displaySocial}).`);
          socialScore += 30;
        } else {
          gaps.push(`Lien ${socialPlatform} restreint ou privé (${displaySocial}) : tes prospects non connectés ne voient pas tes offres.`);
          socialScore += 10;
        }
        gaps.push(`Sur ${socialPlatform}, tes publications disparaissent après 48h et ne ressortent pas dans les requêtes Google et ChatGPT.`);
      } else {
        gaps.push("Aucun lien Facebook ou Instagram fourni pour relier tes réseaux à un parcours client central.");
      }

      const geoScore = gbpData && (gbpData.userRatingCount || 0) >= 10 ? 22 : 10;
      gaps.push("Requête ChatGPT / GEO : sans structure web dédiée, ChatGPT ne peut pas recommander ton entreprise face à tes concurrents.");

      const hasLinkedSite = Boolean(gbpData?.websiteUri);
      const convScore = hasLinkedSite ? 35 : 15;
      if (!hasLinkedSite) {
        gaps.push("Aucun point d'ancrage web ni prise de rendez-vous automatique relié à ta fiche Google.");
      }

      const globalScore = Math.round(localScore * 0.40 + socialScore * 0.20 + geoScore * 0.25 + convScore * 0.15);

      return new Response(JSON.stringify({
        ok: true,
        mode: "local",
        businessName: gbpData?.displayName?.text || businessName,
        scannedSummary: [
          gbpData ? `Requête Google : Fiche trouvée (${gbpData.rating || "N/A"}/5)` : "Requête Google : Fiche non détectée",
          socialChecked ? `${socialPlatform} : ${socialReachable ? "Page vérifiée" : "Accès restreint"}` : "Réseau social : Non renseigné",
          "Requête ChatGPT / GEO : Non visible"
        ],
        globalScore,
        seoScore: Math.min(100, localScore),
        geoScore,
        convScore,
        strengths: strengths.length ? strengths : ["Base sociale existante prête à être connectée à une vitrine d'autorité."],
        gaps
      }), { headers: corsHeaders });
    }

    // --- MODE A : ENTREPRISE AVEC SITE WEB ---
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
        if (llmsText.length > 40 && !llmsText.trim().startsWith("<!DOCTYPE")) hasLlmsTxt = true;
      }

      // Vérification de secours : balise <link rel="llms" href="..."> dans le code HTML (ex. Systeme.io)
      if (!hasLlmsTxt && html) {
        const linkLlmsMatch = html.match(/<link[^>]+rel=["']llms["'][^>]+href=["']([^"']+)["']/i)
                           || html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']llms["']/i);
        if (linkLlmsMatch && linkLlmsMatch[1]) {
          try {
            const externalLlmsUrl = new URL(linkLlmsMatch[1], origin).toString();
            const extRes = await fetch(externalLlmsUrl, {
              headers: { "User-Agent": "PublicationWebAuditBot/2.0" },
              cf: { cacheTtl: 300 }
            });
            if (extRes.ok) {
              const extText = await extRes.text();
              if (extText.length > 40 && !extText.trim().startsWith("<!DOCTYPE")) hasLlmsTxt = true;
            }
          } catch (_) {}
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
    const hasSocialLinksOnSite = /facebook\.com|instagram\.com|tiktok\.com|youtube\.com|linkedin\.com/i.test(html);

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
    if (hasSocialLinksOnSite) convScore += 25;
    if (hasViewport) convScore += 15;
    convScore = Math.min(100, convScore);

    const globalScore = fetchOk
      ? Math.round(seoRaw * 0.35 + geoScore * 0.40 + convScore * 0.25)
      : 15;

    const strengths = [];
    const gaps = [];

    if (isHttps) strengths.push("Connexion sécurisée HTTPS active.");
    else gaps.push("Certificat HTTPS manquant : pénalité sur les requêtes Google.");

    if (hasTitle && hasMetaDesc) strengths.push(`Signaux SEO détectés (« ${titleText.slice(0, 55)}${titleText.length > 55 ? "..." : ""} »).`);
    else gaps.push("Balise Titre ou Meta-Description manquante pour capter les requêtes Google.");

    if (hasSocialLinksOnSite) strengths.push("Réseaux sociaux reliés au site web détectés.");
    else gaps.push("Aucun lien vers tes réseaux sociaux détecté sur la page d'accueil.");

    if (gbpData) strengths.push(`Fiche Google associée détectée (${gbpData.rating || "N/A"}/5, ${gbpData.userRatingCount || 0} avis).`);

    if (hasSchemaJsonLd && hasLocalBusinessSchema) {
      strengths.push("Structure GEO active : ton entreprise est lisible lors d'une requête ChatGPT.");
    } else {
      gaps.push("Requête ChatGPT / GEO : signaux structurés manquants, l'IA recommande tes concurrents à ta place.");
    }

    if (hasLlmsTxt) strengths.push("Indexation IA directe (/llms.txt) détectée.");
    else gaps.push("Fichier d'indexation IA (/llms.txt) absent : visibilité limitée dans les réponses génératives.");

    if (hasCtaBooking) strengths.push("Tunnel de contact ou réservation détecté sur le site.");
    else gaps.push("Aucun tunnel de prise de rendez-vous immédiat repéré.");

    return new Response(JSON.stringify({
      ok: true,
      mode: "web",
      businessName: gbpData?.displayName?.text || businessName || parsedUrl.hostname,
      scannedSummary: [
        `Requête Google / SEO : ${parsedUrl.hostname} (${isHttps ? "HTTPS" : "HTTP"})`,
        `Requête ChatGPT / GEO : ${hasSchemaJsonLd && hasLlmsTxt ? "Optimisé" : "À structurer"}`,
        gbpData ? `Fiche Google : ${gbpData.rating || "N/A"}/5 (${gbpData.userRatingCount || 0} avis)` : "Fiche Google : Non liée"
      ],
      globalScore,
      seoScore: seoRaw,
      geoScore,
      convScore,
      strengths,
      gaps
    }), { headers: corsHeaders });
  }
};
