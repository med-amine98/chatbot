// server.js - Backend de scraping pour Assistant RH
import express from 'express';
import axios from 'axios';
import cheerio from 'cheerio';
import cors from 'cors';

const app = express();

// Middleware
app.use(cors({
    origin: ['http://localhost:5500', 'http://127.0.0.1:5500', 'http://localhost:3000', 'http://127.0.0.1:3000'],
    credentials: true
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Cache pour éviter de surcharger les serveurs
const cache = new Map();
const CACHE_DURATION = 10 * 60 * 1000; // 10 minutes

// Headers pour le scraping
const SCRAPING_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
    'Accept-Encoding': 'gzip, deflate, br',
    'Connection': 'keep-alive',
    'Upgrade-Insecure-Requests': '1'
};

// ==================== SOURCES SPÉCIFIQUES RH ====================

// 1. SERVICE-PUBLIC.FR - Site officiel du gouvernement français
async function searchServicePublic(query) {
    const cacheKey = `service-public:${query}`;
    const cached = cache.get(cacheKey);
    
    if (cached && (Date.now() - cached.timestamp < CACHE_DURATION)) {
        console.log(`Cache hit pour Service-Public: ${query}`);
        return cached.data;
    }
    
    try {
        const url = `https://www.service-public.fr/recherche/search?query=${encodeURIComponent(query)}&page=1`;
        
        console.log(`Recherche Service-Public: ${query}`);
        const response = await axios.get(url, {
            headers: SCRAPING_HEADERS,
            timeout: 15000
        });
        
        const $ = cheerio.load(response.data);
        const results = [];
        
        // Chercher dans les résultats
        $('.result-content').slice(0, 5).each((i, elem) => {
            const title = $(elem).find('h3').text().trim();
            const description = $(elem).find('p').text().trim();
            let link = $(elem).find('a').attr('href');
            
            if (title && description) {
                // Compléter l'URL si relative
                if (link && !link.startsWith('http')) {
                    link = 'https://www.service-public.fr' + (link.startsWith('/') ? link : '/' + link);
                }
                
                results.push({
                    title: title,
                    description: description.substring(0, 300) + '...',
                    url: link || url,
                    source: 'service-public.fr',
                    icon: 'fas fa-landmark',
                    category: 'government'
                });
            }
        });
        
        // Fallback si pas de résultats structurés
        if (results.length === 0) {
            const pageText = $('body').text().substring(0, 1000);
            if (pageText.length > 100) {
                results.push({
                    title: `Service-Public: ${query}`,
                    description: pageText.substring(0, 400) + '...',
                    url: url,
                    source: 'service-public.fr',
                    icon: 'fas fa-landmark',
                    category: 'government'
                });
            }
        }
        
        cache.set(cacheKey, { data: results, timestamp: Date.now() });
        return results;
        
    } catch (error) {
        console.error('Erreur Service-Public:', error.message);
        return [];
    }
}

// 2. LEGIFRANCE - Code du travail français
async function searchLegifrance(query) {
    try {
        const url = `https://www.legifrance.gouv.fr/recherche?q=${encodeURIComponent(query + ' code du travail')}&tab=ALL`;
        
        const response = await axios.get(url, {
            headers: SCRAPING_HEADERS,
            timeout: 15000
        });
        
        const $ = cheerio.load(response.data);
        const results = [];
        
        $('.result-item').slice(0, 3).each((i, elem) => {
            const title = $(elem).find('.title').text().trim();
            const description = $(elem).find('.description').text().trim();
            const link = $(elem).find('a').attr('href');
            
            if (title) {
                results.push({
                    title: title,
                    description: description || 'Document officiel du code du travail',
                    url: link ? 'https://www.legifrance.gouv.fr' + link : url,
                    source: 'Legifrance',
                    icon: 'fas fa-gavel',
                    category: 'legal'
                });
            }
        });
        
        return results;
        
    } catch (error) {
        console.error('Erreur Legifrance:', error.message);
        return [];
    }
}

// 3. WIKIPÉDIA - Articles généraux sur les sujets RH
async function searchWikipedia(query, lang = 'fr') {
    const cacheKey = `wiki:${lang}:${query}`;
    const cached = cache.get(cacheKey);
    
    if (cached && (Date.now() - cached.timestamp < CACHE_DURATION)) {
        console.log(`Cache hit pour Wikipedia: ${query}`);
        return cached.data;
    }
    
    try {
        const url = `https://${lang}.wikipedia.org/w/api.php`;
        const params = {
            action: 'query',
            format: 'json',
            list: 'search',
            srsearch: query,
            srlimit: 5,
            srprop: 'snippet',
            utf8: 1,
            origin: '*'
        };
        
        console.log(`Recherche Wikipedia: ${query}`);
        const response = await axios.get(url, { params, timeout: 10000 });
        const searchResults = response.data.query?.search || [];
        
        if (searchResults.length === 0) {
            cache.set(cacheKey, { data: [], timestamp: Date.now() });
            return [];
        }
        
        // Récupérer les extraits pour les premiers résultats
        const pageIds = searchResults.slice(0, 3).map(r => r.pageid).join('|');
        const contentParams = {
            action: 'query',
            format: 'json',
            pageids: pageIds,
            prop: 'extracts|info',
            exintro: true,
            explaintext: true,
            exsentences: 3,
            inprop: 'url',
            origin: '*'
        };
        
        const contentRes = await axios.get(url, { params: contentParams, timeout: 10000 });
        const pages = contentRes.data.query?.pages || {};
        
        const formattedResults = Object.values(pages)
            .filter(page => page.extract)
            .map(page => ({
                title: page.title,
                extract: page.extract.substring(0, 400) + '...',
                snippet: searchResults.find(r => r.pageid === page.pageid)?.snippet || '',
                url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`,
                source: 'wikipedia',
                icon: 'fab fa-wikipedia-w',
                category: 'encyclopedia'
            }));
        
        cache.set(cacheKey, { data: formattedResults, timestamp: Date.now() });
        return formattedResults;
        
    } catch (error) {
        console.error('Erreur Wikipedia:', error.message);
        return [];
    }
}

// 4. ACTUALITÉS RH - Sites spécialisés
async function searchRHNews(query) {
    const cacheKey = `rh-news:${query}`;
    const cached = cache.get(cacheKey);
    
    if (cached && (Date.now() - cached.timestamp < CACHE_DURATION)) {
        console.log(`Cache hit pour RH News: ${query}`);
        return cached.data;
    }
    
    const newsSources = [
        {
            name: 'Journal du Net - RH',
            url: `https://www.journaldunet.com/management/ressources-humaines/${encodeURIComponent(query.replace(/ /g, '-'))}`,
            selector: '.title a, .text-content p',
            baseUrl: 'https://www.journaldunet.com'
        },
        {
            name: 'Focus RH',
            url: `https://www.focusrh.com/search?q=${encodeURIComponent(query)}`,
            selector: '.article-title, .article-excerpt',
            baseUrl: 'https://www.focusrh.com'
        },
        {
            name: 'L\'Express - Emploi',
            url: `https://www.lexpress.fr/emploi/${encodeURIComponent(query.replace(/ /g, '-'))}`,
            selector: '.title a, .chapo',
            baseUrl: 'https://www.lexpress.fr'
        }
    ];
    
    const allResults = [];
    
    for (const source of newsSources) {
        try {
            console.log(`Scraping ${source.name}: ${query}`);
            const response = await axios.get(source.url, {
                headers: SCRAPING_HEADERS,
                timeout: 15000
            });
            
            const $ = cheerio.load(response.data);
            
            // Trouver les articles
            $('article, .article, .news-item, .post').each((i, elem) => {
                if (i >= 3) return; // Limiter à 3 par source
                
                const title = $(elem).find('h2, h3, .title, .article-title').first().text().trim();
                const description = $(elem).find('p, .description, .excerpt, .chapo').first().text().trim();
                let link = $(elem).find('a').first().attr('href');
                
                if (title && description && title.length > 10) {
                    // Convertir les URLs relatives en absolues
                    if (link && !link.startsWith('http')) {
                        link = source.baseUrl + (link.startsWith('/') ? link : '/' + link);
                    }
                    
                    const pubDate = $(elem).find('time, .date').first().text().trim() || new Date().toISOString();
                    
                    allResults.push({
                        title: title,
                        description: description.substring(0, 250) + '...',
                        link: link || source.url,
                        source: source.name,
                        pubDate: pubDate,
                        icon: 'fas fa-newspaper',
                        category: 'news'
                    });
                }
            });
            
            // Attendre entre les requêtes
            await new Promise(resolve => setTimeout(resolve, 800));
            
        } catch (error) {
            console.log(`${source.name} non disponible:`, error.message);
            continue;
        }
    }
    
    // Fallback Google News RSS
    if (allResults.length === 0) {
        try {
            const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(query + ' RH ressources humaines')}&hl=fr&gl=FR&ceid=FR:fr`;
            const response = await axios.get(rssUrl, { timeout: 10000 });
            const $ = cheerio.load(response.data, { xmlMode: true });
            
            $('item').slice(0, 5).each((i, elem) => {
                allResults.push({
                    title: $(elem).find('title').text(),
                    description: $(elem).find('description').text().replace(/<[^>]*>/g, '').substring(0, 200),
                    link: $(elem).find('link').text(),
                    pubDate: $(elem).find('pubDate').text(),
                    source: 'Google News',
                    icon: 'fab fa-google',
                    category: 'news'
                });
            });
        } catch (error) {
            console.error('Erreur RSS fallback:', error.message);
        }
    }
    
    cache.set(cacheKey, { data: allResults, timestamp: Date.now() });
    return allResults;
}

// 5. CONVENTIONS COLLECTIVES
async function searchConventions(query) {
    try {
        const url = `https://www.legifrance.gouv.fr/liste/code?etatTexte=VIGUEUR&nature=${encodeURIComponent('Convention collective')}`;
        
        const response = await axios.get(url, {
            headers: SCRAPING_HEADERS,
            timeout: 15000
        });
        
        const $ = cheerio.load(response.data);
        const results = [];
        
        // Recherche approximative dans la page
        const pageText = $('body').text();
        const searchTerms = query.toLowerCase().split(' ');
        
        // Extraire des sections pertinentes
        const sections = pageText.split('\n').filter(line => {
            const lineLower = line.toLowerCase();
            return searchTerms.some(term => lineLower.includes(term)) || 
                   line.includes('Convention collective');
        });
        
        sections.slice(0, 5).forEach(line => {
            if (line.trim().length > 20) {
                results.push({
                    title: line.trim().substring(0, 100),
                    description: 'Convention collective - Consultez le texte officiel sur Legifrance',
                    url: 'https://www.legifrance.gouv.fr/liste/code?etatTexte=VIGUEUR',
                    source: 'Legifrance - Conventions',
                    icon: 'fas fa-file-contract',
                    category: 'legal'
                });
            }
        });
        
        return results;
        
    } catch (error) {
        console.error('Erreur conventions:', error.message);
        return [];
    }
}

// 6. INFORMATIONS URSSAF
async function searchURSSAF(query) {
    try {
        const url = `https://www.urssaf.fr/portail/home.html`;
        
        const response = await axios.get(url, {
            headers: SCRAPING_HEADERS,
            timeout: 15000
        });
        
        const $ = cheerio.load(response.data);
        const results = [];
        
        // Recherche dans le contenu principal
        $('h2, h3, .title').each((i, elem) => {
            const title = $(elem).text().trim();
            if (title.toLowerCase().includes(query.toLowerCase()) || 
                title.includes('URSSAF') || 
                title.includes('cotisation') || 
                title.includes('social')) {
                
                const description = $(elem).next('p').text().trim() || 'Information URSSAF - Site officiel';
                
                results.push({
                    title: title,
                    description: description.substring(0, 200),
                    url: url,
                    source: 'URSSAF',
                    icon: 'fas fa-building',
                    category: 'social'
                });
            }
        });
        
        return results.slice(0, 3);
        
    } catch (error) {
        console.error('Erreur URSSAF:', error.message);
        return [];
    }
}

// ==================== ROUTES API ====================

// Route de santé
app.get('/api/health', (req, res) => {
    res.json({
        status: 'online',
        service: 'RH Scraping API',
        version: '1.0.0',
        timestamp: new Date().toISOString(),
        cacheSize: cache.size,
        endpoints: [
            'POST /api/search',
            'GET /api/health',
            'GET /api/wiki/:title'
        ],
        features: [
            'service-public.fr scraping',
            'legifrance code du travail',
            'wikipedia articles',
            'actualités RH',
            'conventions collectives',
            'informations URSSAF'
        ]
    });
});

// ROUTE PRINCIPALE DE RECHERCHE RH
app.post('/api/search', async (req, res) => {
    const { query, sources = ['wikipedia', 'trusted', 'news'] } = req.body;
    
    if (!query || query.trim().length < 2) {
        return res.status(400).json({ 
            error: 'Requête trop courte',
            message: 'Veuillez fournir une requête d\'au moins 2 caractères'
        });
    }
    
    console.log(`Recherche RH: "${query}" - Sources: ${sources.join(', ')}`);
    
    try {
        // Recherche parallèle sur toutes les sources demandées
        const searchPromises = [];
        
        if (sources.includes('wikipedia')) {
            searchPromises.push(searchWikipedia(query));
        }
        
        if (sources.includes('trusted')) {
            // Service-Public est la source fiable principale pour RH
            searchPromises.push(searchServicePublic(query));
        }
        
        if (sources.includes('news')) {
            searchPromises.push(searchRHNews(query));
        }
        
        if (sources.includes('legal')) {
            searchPromises.push(searchLegifrance(query));
        }
        
        if (sources.includes('conventions')) {
            searchPromises.push(searchConventions(query));
        }
        
        if (sources.includes('urssaf')) {
            searchPromises.push(searchURSSAF(query));
        }
        
        const results = await Promise.allSettled(searchPromises);
        
        // Formater les résultats
        const formattedResults = {
            wikipedia: [],
            trusted: [],
            news: [],
            legal: [],
            conventions: [],
            urssaf: [],
            query: query,
            timestamp: new Date().toISOString(),
            sourcesUsed: sources,
            suggestions: getSearchSuggestions(query)
        };
        
        // Organiser les résultats par source
        results.forEach((result, index) => {
            if (result.status === 'fulfilled' && result.value && result.value.length > 0) {
                if (sources[index] === 'wikipedia') {
                    formattedResults.wikipedia = result.value;
                } else if (sources[index] === 'trusted') {
                    formattedResults.trusted = result.value;
                } else if (sources[index] === 'news') {
                    formattedResults.news = result.value;
                } else if (sources[index] === 'legal') {
                    formattedResults.legal = result.value;
                } else if (sources[index] === 'conventions') {
                    formattedResults.conventions = result.value;
                } else if (sources[index] === 'urssaf') {
                    formattedResults.urssaf = result.value;
                }
            }
        });
        
        console.log(`Recherche terminée: ${formattedResults.wikipedia.length} wiki, ${formattedResults.trusted.length} trusted, ${formattedResults.news.length} news`);
        
        res.json(formattedResults);
        
    } catch (error) {
        console.error('Erreur recherche RH:', error);
        res.status(500).json({ 
            error: 'Erreur lors de la recherche RH',
            message: error.message,
            timestamp: new Date().toISOString()
        });
    }
});

// ROUTE SPÉCIALISÉE WIKIPÉDIA
app.get('/api/wiki/:title', async (req, res) => {
    try {
        const { title } = req.params;
        const { lang = 'fr' } = req.query;
        
        console.log(`Requête Wikipedia détaillée: ${title}`);
        
        const url = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
        const response = await axios.get(url, { timeout: 10000 });
        
        res.json({
            title: response.data.title,
            extract: response.data.extract,
            description: response.data.description,
            thumbnail: response.data.thumbnail?.source,
            url: response.data.content_urls.desktop.page,
            lang: lang,
            timestamp: new Date().toISOString()
        });
        
    } catch (error) {
        console.error('Erreur Wikipedia détaillée:', error.message);
        res.status(404).json({ 
            error: 'Article non trouvé',
            message: error.message,
            timestamp: new Date().toISOString()
        });
    }
});

// ROUTE DE SUGGESTIONS DE RECHERCHE
app.get('/api/suggestions/:query', (req, res) => {
    const { query } = req.params;
    const suggestions = getSearchSuggestions(query);
    
    res.json({
        query: query,
        suggestions: suggestions,
        timestamp: new Date().toISOString()
    });
});

// ROUTE CACHE INFO
app.get('/api/cache-info', (req, res) => {
    const cacheInfo = {
        size: cache.size,
        entries: Array.from(cache.keys()).slice(0, 20),
        timestamp: new Date().toISOString()
    };
    
    res.json(cacheInfo);
});

// ROUTE CLEAR CACHE
app.delete('/api/cache', (req, res) => {
    const beforeSize = cache.size;
    cache.clear();
    
    res.json({
        message: 'Cache vidé',
        clearedEntries: beforeSize,
        newSize: cache.size,
        timestamp: new Date().toISOString()
    });
});

// ==================== FONCTIONS UTILITAIRES ====================

function getSearchSuggestions(query) {
    const queryLower = query.toLowerCase();
    const suggestions = [];
    
    // Suggestions basées sur le contenu de la requête
    if (queryLower.includes('congé') || queryLower.includes('vacance')) {
        suggestions.push('Calcul congés payés 2024', 'Congés maladie', 'RTT');
    }
    
    if (queryLower.includes('contrat') || queryLower.includes('embauche')) {
        suggestions.push('Modèle contrat CDI', 'Contrat CDD', 'Période d\'essai');
    }
    
    if (queryLower.includes('salaire') || queryLower.includes('paie')) {
        suggestions.push('Calcul salaire net', 'Grille salariale', 'Prime');
    }
    
    if (queryLower.includes('licenciement') || queryLower.includes('rupture')) {
        suggestions.push('Procédure licenciement', 'Rupture conventionnelle', 'Indemnités');
    }
    
    if (queryLower.includes('formation') || queryLower.includes('développement')) {
        suggestions.push('Plan de formation', 'CPF', 'Formation professionnelle');
    }
    
    // Suggestions générales RH
    suggestions.push(
        'Convention collective',
        'Droit du travail 2024',
        'Entretien annuel',
        'Organigramme',
        'Recrutement'
    );
    
    return [...new Set(suggestions)].slice(0, 10);
}

// Gestion des erreurs 404
app.use((req, res) => {
    res.status(404).json({
        error: 'Route non trouvée',
        path: req.path,
        method: req.method,
        timestamp: new Date().toISOString()
    });
});

// Gestion des erreurs globales
app.use((error, req, res, next) => {
    console.error('Erreur serveur RH:', error);
    res.status(500).json({
        error: 'Erreur interne du serveur RH',
        message: error.message,
        timestamp: new Date().toISOString()
    });
});

// ==================== DÉMARRAGE DU SERVEUR ====================

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
    console.log(`🚀 Serveur RH de scraping démarré sur le port ${PORT}`);
    console.log(`📡 Endpoints disponibles:`);
    console.log(`   POST http://localhost:${PORT}/api/search`);
    console.log(`   GET  http://localhost:${PORT}/api/health`);
    console.log(`   GET  http://localhost:${PORT}/api/wiki/:title`);
    console.log(`🔧 Mode: ${process.env.NODE_ENV || 'développement'}`);
    console.log(`💾 Cache initial: ${cache.size} entrées`);
});

// Nettoyage périodique du cache
setInterval(() => {
    const now = Date.now();
    let cleaned = 0;
    
    for (const [key, value] of cache.entries()) {
        if (now - value.timestamp > CACHE_DURATION * 2) {
            cache.delete(key);
            cleaned++;
        }
    }
    
    if (cleaned > 0) {
        console.log(`🧹 Cache RH nettoyé: ${cleaned} entrées expirées`);
    }
}, 30 * 60 * 1000); // Toutes les 30 minutes

// Gestion de l'arrêt propre
process.on('SIGTERM', () => {
    console.log('🛑 Arrêt du serveur RH...');
    process.exit(0);
});

process.on('SIGINT', () => {
    console.log('🛑 Interruption du serveur RH...');
    process.exit(0);
});