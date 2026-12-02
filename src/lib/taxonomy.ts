/**
 * DevVibe services and sub-services, exactly as listed on devvibe.com ("Our Solutions").
 * `terms` decide whether a trend fits (strong match), `weak` terms only help when combined,
 * `seeds` start keyword research, `leadValue` (1-3) is how valuable a lead usually is.
 * `schemaId` points at the matching Service node in the site's existing JSON-LD.
 */
export type SubService = {
  slug: string;
  name: string;
  terms: string[];
  weak?: string[];
  seeds: string[];
  leadValue: 1 | 2 | 3;
  links?: string[];
};

export type Service = {
  slug: string;
  name: string;
  summary: string;
  schemaId: string;
  pageUrl: string;
  subs: SubService[];
};

const SITE = "https://devvibe.com";

export const SERVICES: Service[] = [
  {
    slug: "ai-native-engineering",
    name: "AI Native Engineering",
    summary: "AI agents, generative AI, RAG, computer vision, predictive AI and safe AI in production.",
    schemaId: `${SITE}/services/ai-development/`,
    pageUrl: `${SITE}/services/ai-development/`,
    subs: [
      {
        slug: "ai-agents",
        name: "AI Agents",
        terms: ["ai agent", "ai agents", "agentic", "multi-agent", "autonomous agent", "agent framework", "model context protocol", "mcp server", "a2a protocol", "langgraph", "crewai", "autogen", "computer use agent", "ai copilot", "ai assistant for business", "agentic ai", "ai code agents", "coding agents", "code agents"],
        weak: ["agent", "agents", "copilot", "assistant", "mcp"],
        seeds: ["ai agent development", "custom ai agents for", "ai agents for business", "ai agent development cost", "agentic ai for"],
        leadValue: 3,
        links: [`${SITE}/how-to-choose-ai-agent-development-company/`, `${SITE}/#ai-agents`],
      },
      {
        slug: "generative-ai",
        name: "Generative AI",
        terms: ["generative ai", "genai", "large language model", "llm", "llms", "fine-tuning", "fine tuning", "foundation model", "prompt engineering", "diffusion model", "text-to-video", "text-to-image", "openai", "chatgpt", "google gemini", "gemini ai", "gemini 3", "gemini 4", "claude ai", "anthropic", "llama 4", "mistral ai", "gpt-5", "gpt-6", "deepseek"],
        weak: ["ai model", "chatbot", "gemini", "claude", "llama", "mistral", "ai"],
        seeds: ["generative ai development", "generative ai for business", "llm app development", "custom llm for"],
        leadValue: 2,
        links: [`${SITE}/#generative-ai`, `${SITE}/best-ai-app-builders-lovable-ai-vs-base44-vs-bolt-new/`],
      },
      {
        slug: "rag-enterprise-knowledge",
        name: "RAG & Enterprise Knowledge",
        terms: ["rag pipeline", "rag pipelines", "rag system", "rag systems", "rag application", "rag chatbot", "agentic rag", "rag architecture", "retrieval-augmented", "retrieval augmented", "vector database", "embeddings", "enterprise search", "semantic search", "graphrag", "pgvector", "weaviate", "knowledge graph", "chat with your data", "document ai"],
        weak: ["rag", "knowledge base", "retrieval", "llm", "pinecone"],
        seeds: ["rag development", "enterprise rag", "rag chatbot for", "ai knowledge base for"],
        leadValue: 3,
        links: [`${SITE}/#rag-enterprise-knowledge`],
      },
      {
        slug: "computer-vision",
        name: "Computer Vision",
        terms: ["computer vision", "image recognition", "object detection", "visual inspection", "defect detection", "ocr", "video analytics", "yolov8", "yolo model", "image segmentation", "face recognition", "vision ai", "machine vision", "vision language model"],
        weak: ["camera", "image", "video", "inspection", "yolo"],
        seeds: ["computer vision development", "ai visual inspection", "computer vision for manufacturing", "video analytics software"],
        leadValue: 3,
        links: [`${SITE}/#computer-vision`, `${SITE}/projects/automated-screening-system/`],
      },
      {
        slug: "predictive-ai",
        name: "Predictive AI",
        terms: ["predictive analytics", "predictive maintenance", "demand forecasting", "forecasting model", "anomaly detection", "churn prediction", "time series", "predictive ai", "machine learning model"],
        weak: ["forecast", "prediction", "machine learning"],
        seeds: ["predictive maintenance software", "demand forecasting ai", "predictive analytics for"],
        leadValue: 3,
        links: [`${SITE}/#predictive-ai`, `${SITE}/projects/ai-powered-real-estate-insurance-valuation/`],
      },
      {
        slug: "ai-automation",
        name: "AI Automation",
        terms: ["ai automation", "intelligent automation", "robotic process automation", "rpa", "ai workflow", "intelligent document processing", "hyperautomation", "automate with ai", "ai-powered automation"],
        weak: ["automation", "automate", "n8n", "zapier"],
        seeds: ["ai automation for business", "ai process automation", "intelligent document processing"],
        leadValue: 3,
        links: [`${SITE}/#ai-automation`, `${SITE}/workflow-automation-software/`],
      },
      {
        slug: "ai-security-guardrails",
        name: "AI Security & Guardrails",
        terms: ["ai security", "ai guardrails", "llm guardrails", "prompt injection", "llm jailbreak", "llm security", "ai red teaming", "red teaming", "owasp llm", "ai firewall", "pii redaction", "data leakage", "ai safety"],
        weak: ["security", "breach", "vulnerability", "guardrails", "jailbreak"],
        seeds: ["llm security", "ai guardrails for", "prompt injection protection"],
        leadValue: 2,
        links: [`${SITE}/#ai-security-guardrails`],
      },
      {
        slug: "ai-evaluation-observability",
        name: "AI Evaluation & Observability",
        terms: ["llm evaluation", "ai evaluation", "llm evals", "llm observability", "ai observability", "ai hallucination", "ai hallucinations", "llm hallucination", "model monitoring", "llmops", "mlops", "langsmith", "ai benchmark"],
        weak: ["evals", "benchmark", "monitoring", "tracing", "hallucination", "hallucinations"],
        seeds: ["llm evaluation tools", "ai observability", "llm monitoring for"],
        leadValue: 2,
        links: [`${SITE}/#ai-evaluation-observability`],
      },
    ],
  },
  {
    slug: "product-engineering",
    name: "Product Engineering",
    summary: "SaaS, web and mobile apps, APIs, MVPs and custom software built to scale.",
    schemaId: `${SITE}/services/software-development/`,
    pageUrl: `${SITE}/services/software-development/`,
    subs: [
      {
        slug: "saas-development",
        name: "SaaS Development",
        terms: ["saas", "multi-tenant", "b2b saas", "micro-saas", "saas platform", "subscription software"],
        weak: ["subscription", "platform"],
        seeds: ["saas development company", "build a saas", "saas development cost"],
        leadValue: 3,
        links: [`${SITE}/saas-creation-framework/`, `${SITE}/how-to-choose-the-right-saas-integration-software/`],
      },
      {
        slug: "web-applications",
        name: "Web Applications",
        terms: ["web app", "web application", "web applications", "next.js", "progressive web app", "react framework", "web development framework", "node.js", "website development", "website design", "website redesign", "web design", "asp.net", "asp.net core"],
        weak: ["react", "javascript", "typescript", "frontend", "browser"],
        seeds: ["custom web application development", "web app development company", "web application development cost"],
        leadValue: 2,
        links: [`${SITE}/custom-web-application-development/`, `${SITE}/services/website-development/`],
      },
      {
        slug: "mobile-apps",
        name: "Mobile Apps",
        terms: ["mobile app", "mobile apps", "ios app", "android app", "flutter app", "flutter development", "react native", "cross-platform app", "swiftui", "kotlin multiplatform", "app development", "android studio"],
        weak: ["ios", "android", "app", "flutter", "app store", "google play"],
        seeds: ["mobile app development company", "app development cost", "flutter app development"],
        leadValue: 3,
        links: [`${SITE}/services/application-development/`, `${SITE}/best-cross-platform-app-development-services-2026/`],
      },
      {
        slug: "apis-integrations",
        name: "APIs & Integrations",
        terms: ["rest api", "graphql", "api integration", "api integrations", "webhook", "webhooks", "api gateway", "openapi", "third-party integration"],
        weak: ["api", "apis", "integration", "sdk"],
        seeds: ["api integration services", "custom api development", "api development company"],
        leadValue: 2,
        links: [`${SITE}/difference-between-rest-api-and-restful-api/`, `${SITE}/how-to-choose-the-right-saas-integration-software/`],
      },
      {
        slug: "mvp-development",
        name: "MVP Development",
        terms: ["mvp development", "mvp software", "build an mvp", "mvp for startups", "saas mvp", "mvp app", "minimum viable product", "proof of concept", "vibe coding", "vibe-coded", "no-code", "low-code", "lovable ai", "lovable.dev", "bolt.new", "base44", "startup prototype"],
        weak: ["mvp", "prototype", "startup", "founder", "poc"],
        seeds: ["mvp development company", "mvp development cost", "build an mvp for"],
        leadValue: 3,
        links: [`${SITE}/mvp-development-company-cost-in-the-usa-in-2026/`, `${SITE}/vibe-coding-to-production/`, `${SITE}/lean-technical-partner-to-build-scalable-mvps/`],
      },
      {
        slug: "custom-software",
        name: "Custom Software",
        terms: ["custom software", "bespoke software", "software development company", "software outsourcing", "offshore development", "nearshore", "dedicated development team", "hire developers", "software development outsourcing", "top software companies", "software development companies", "best software companies"],
        weak: ["software development", "outsourcing", "developers"],
        seeds: ["custom software development company", "software development outsourcing", "hire software developers"],
        leadValue: 3,
        links: [`${SITE}/custom-software-development-partner/`, `${SITE}/advantages-and-disadvantages-of-bespoke-software/`, `${SITE}/hire-software-developers-from-pakistan-for-us/`],
      },
      {
        slug: "software-architecture",
        name: "Software Architecture",
        terms: ["software architecture", "microservices", "event-driven", "system design", "domain-driven design", "architecture review", "serverless architecture", "modular monolith", "cto as a service", "fractional cto", "technical co-founder", "technical partner"],
        weak: ["architecture", "monolith", "technical debt"],
        seeds: ["software architecture consulting", "microservices vs monolith", "software architecture review"],
        leadValue: 2,
        links: [`${SITE}/vibe-coding-to-production/`, `${SITE}/services/cto-as-a-service/`],
      },
      {
        slug: "scaling-performance",
        name: "Scaling & Performance",
        terms: ["scalability", "performance optimization", "load testing", "database scaling", "autoscaling", "site reliability", "latency optimization", "high availability"],
        weak: ["performance", "latency", "caching", "kubernetes", "outage"],
        seeds: ["application performance optimization", "how to scale a web application", "database scaling"],
        leadValue: 2,
        links: [`${SITE}/services/consult-scale/`, `${SITE}/vibe-coding-to-production/`],
      },
    ],
  },
  {
    slug: "robotics-connected-systems",
    name: "Robotics & Connected Systems",
    summary: "Robotics, IoT products, custom hardware, Industrial IoT and RF engineering.",
    schemaId: `${SITE}/services/robotics-iot-iiot-solutions/`,
    pageUrl: `${SITE}/services/robotics-iot-iiot-solutions/`,
    subs: [
      {
        slug: "robotics-development",
        name: "Robotics Development",
        terms: ["robotics", "ros 2", "ros2", "autonomous mobile robot", "cobot", "cobots", "humanoid robot", "humanoid robots", "robotic arm", "robot software", "warehouse robots", "visual slam", "physical ai"],
        weak: ["robot", "robots", "drone", "drones", "autonomous", "slam"],
        seeds: ["robotics software development", "custom robotics development", "ros development company"],
        leadValue: 3,
        links: [`${SITE}/projects/autonomous-fleet-management-system/`],
      },
      {
        slug: "iot-product-development",
        name: "IoT Product Development",
        terms: ["iot", "internet of things", "connected device", "connected devices", "smart device", "embedded firmware", "esp32", "lorawan", "matter protocol", "ble device", "iot platform", "wearable device"],
        weak: ["firmware", "embedded", "sensor", "sensors", "wearable", "bluetooth"],
        seeds: ["iot product development", "iot development company", "iot app development"],
        leadValue: 3,
        links: [`${SITE}/projects/smart-health-pod/`],
      },
      {
        slug: "custom-hardware-development",
        name: "Custom Hardware Development",
        terms: ["hardware development", "pcb design", "electronics design", "embedded hardware", "fpga", "microcontroller", "chip design", "hardware prototype", "product design engineering"],
        weak: ["pcb", "semiconductor", "chip", "chips", "hardware"],
        seeds: ["custom hardware development", "pcb design services", "electronics product development"],
        leadValue: 3,
        links: [`${SITE}/projects/ai-powered-cardio-jacket-ecg-innovation/`, `${SITE}/industries/semiconductor-soc/`],
      },
      {
        slug: "industrial-iot",
        name: "Industrial IoT (IIoT)",
        terms: ["iiot", "industrial iot", "industry 4.0", "smart factory", "smart manufacturing", "scada", "opc ua", "digital twin", "manufacturing execution system", "predictive maintenance", "oee", "industrial automation", "plc programming", "plc integration", "unified namespace", "industrial ai"],
        weak: ["manufacturing", "factory", "factories", "mqtt", "edge computing", "industrial", "plc"],
        seeds: ["industrial iot solutions", "iiot platform", "smart factory software", "manufacturing execution system"],
        leadValue: 3,
        links: [`${SITE}/smart-manufacturing-software/`, `${SITE}/ai-industrial-automation-vs-traditional-systems/`, `${SITE}/projects/smart-factory-in-motion-the-future-of-intelligent-manufacturing/`],
      },
      {
        slug: "rf-microwave-engineering",
        name: "RF & Microwave Engineering",
        terms: ["rf engineering", "rf design", "radio frequency", "microwave engineering", "antenna design", "mmwave", "satellite communication", "radar system", "wireless design", "5g ran", "6g"],
        weak: ["rf", "antenna", "5g", "radar", "satellite", "wireless"],
        seeds: ["rf design services", "antenna design company", "rf engineering services"],
        leadValue: 2,
        links: [`${SITE}/services/robotics-iot-iiot-solutions/`],
      },
    ],
  },
  {
    slug: "enterprise-systems-automation",
    name: "Enterprise Systems & Automation",
    summary: "ERP, CRM, workflow automation, integrations, modernization and governed AI operations.",
    schemaId: `${SITE}/services/software-development/`,
    pageUrl: `${SITE}/custom-erp-software-development-services/`,
    subs: [
      {
        slug: "erp-business-systems",
        name: "ERP & Business Systems",
        terms: ["erp", "enterprise resource planning", "odoo", "netsuite", "dynamics 365", "s/4hana", "sap s/4hana", "inventory management", "lawson software", "infor lawson", "business systems"],
        weak: ["sap", "inventory", "accounting software", "procurement"],
        seeds: ["custom erp development", "erp implementation", "erp software for"],
        leadValue: 3,
        links: [`${SITE}/custom-erp-software-development-services/`, `${SITE}/lawson-software-in-inventory-management/`],
      },
      {
        slug: "crm-customer-operations",
        name: "CRM & Customer Operations",
        terms: ["crm", "customer relationship management", "salesforce", "hubspot", "customer support automation", "contact center", "customer operations", "zendesk", "customer service ai"],
        weak: ["customer support", "sales pipeline", "lead management"],
        seeds: ["custom crm development", "crm integration services", "crm for"],
        leadValue: 3,
      },
      {
        slug: "workflow-automation",
        name: "Workflow Automation",
        terms: ["workflow automation", "business process automation", "process automation", "approval workflow", "power automate", "no-code automation", "workflow software"],
        weak: ["workflow", "workflows", "n8n", "zapier", "automation"],
        seeds: ["workflow automation software", "business process automation services", "automate approvals"],
        leadValue: 3,
        links: [`${SITE}/workflow-automation-software/`],
      },
      {
        slug: "enterprise-integrations",
        name: "Enterprise Integrations",
        terms: ["enterprise integration", "system integration", "ipaas", "middleware", "data integration", "mulesoft", "integration platform", "edi integration", "etl pipeline"],
        weak: ["integration", "integrations", "etl", "edi"],
        seeds: ["enterprise integration services", "system integration company", "erp integration"],
        leadValue: 3,
        links: [`${SITE}/how-to-choose-the-right-saas-integration-software/`],
      },
      {
        slug: "legacy-modernization",
        name: "Legacy Modernization",
        terms: ["legacy modernization", "legacy system", "legacy systems", "mainframe", "cobol", "application modernization", "legacy migration", "ms access", "visual basic"],
        weak: ["legacy", "modernization", "rewrite", "technical debt"],
        seeds: ["legacy system modernization", "legacy application modernization services", "migrate legacy software"],
        leadValue: 3,
        links: [`${SITE}/is-ms-access-still-relevant/`, `${SITE}/asp-net-mvc-vs-asp-net-core/`],
      },
      {
        slug: "cloud-modernization",
        name: "Cloud Modernization",
        terms: ["cloud migration", "cloud modernization", "cloud native", "containerization", "finops", "multi-cloud", "hybrid cloud", "aws migration", "azure migration"],
        weak: ["aws", "azure", "google cloud", "kubernetes", "cloud", "devops"],
        seeds: ["cloud migration services", "cloud modernization strategy", "aws migration for"],
        leadValue: 3,
        links: [`${SITE}/services/consult-scale/`],
      },
      {
        slug: "ai-powered-operations",
        name: "AI-Powered Operations",
        terms: ["aiops", "ai operations", "ai for operations", "ai in supply chain", "ai for logistics", "ai-powered operations", "intelligent operations", "process mining", "operational ai"],
        weak: ["operations", "supply chain", "logistics", "back office"],
        seeds: ["ai for business operations", "ai in supply chain", "ai for logistics companies"],
        leadValue: 3,
        links: [`${SITE}/ai-industrial-automation-vs-traditional-systems/`, `${SITE}/workflow-automation-software/`],
      },
      {
        slug: "ai-governance-secure-deployment",
        name: "AI Governance & Secure Deployment",
        terms: ["ai governance", "eu ai act", "ai act", "ai compliance", "responsible ai", "nist ai rmf", "iso 42001", "private llm", "on-premise llm", "secure ai deployment", "model governance", "data residency", "sovereign ai"],
        weak: ["governance", "compliance", "regulation", "gdpr"],
        seeds: ["ai governance framework", "eu ai act compliance", "private llm deployment"],
        leadValue: 3,
      },
    ],
  },
];

export function getService(slug: string | null | undefined): Service | undefined {
  return SERVICES.find((s) => s.slug === slug);
}

export function getSub(serviceSlug: string | null | undefined, subSlug: string | null | undefined): SubService | undefined {
  return getService(serviceSlug)?.subs.find((s) => s.slug === subSlug);
}

export function findSub(subSlug: string): { service: Service; sub: SubService } | undefined {
  for (const service of SERVICES) {
    const sub = service.subs.find((s) => s.slug === subSlug);
    if (sub) return { service, sub };
  }
  return undefined;
}

/** Label for a service or a sub-service selection, e.g. "Product Engineering › MVP Development". */
export function targetLabel(serviceSlug: string, subSlug?: string | null): string {
  const service = getService(serviceSlug);
  if (!service) return serviceSlug;
  const sub = subSlug ? service.subs.find((s) => s.slug === subSlug) : undefined;
  return sub ? `${service.name} › ${sub.name}` : service.name;
}

/** Words that show a business buyer is searching (raise lead value). */
export const BUYER_TERMS = [
  "cost", "costs", "pricing", "price", "hire", "company", "companies", "agency", "vendor", "vendors", "services", "service provider",
  "development", "build", "implement", "implementation", "enterprise", "best", "vs", "versus", "alternative", "alternatives", "migrate",
  "migration", "integration", "integrate", "consulting", "consultant", "partner", "outsourcing", "roi", "case study", "framework",
  "architecture", "compliance", "how to", "strategy", "for business", "for startups", "for manufacturing", "platform", "solution", "solutions",
];

/** Words that usually mean consumer or news noise, not a B2B buyer (lower the score). */
export const NOISE_TERMS = [
  "stock price", "share price", "shares", "stock", "earnings", "nfl", "nba", "cricket", "football", "match", "lottery", "celebrity",
  "dies", "died", "death", "arrested", "weather", "box office", "trailer", "season", "episode", "login", "outage", "is down", "free download",
  "apk", "cheat", "game", "games", "gaming", "salary", "horoscope", "recipe", "deal", "deals", "black friday", "cyber monday", "giveaway",
  "serie a", "premier league", "la liga", "champions league", "playoffs", "quarterback", "touchdown", "nhl", "mlb", "fifa", "uefa", "concert", "album", "festival",
  "lawsuit", "sued", "rumor", "leak", "leaked", "iphone", "playstation", "xbox", "netflix", "tiktok",
  "buy rating", "sell rating", "price target", "analyst", "analysts", "investors", "stocks", "nasdaq", "nyse", "dividend",
  "q1", "q2", "q3", "q4", "quarterly results", "market cap", "stock chart", "etf", "crypto", "bitcoin", "call option", "put option",
];

/** Learner or job-seeker wording: real searches, but rarely from someone who will hire DevVibe. */
export const LEARNER_TERMS = ["for dummies", "for beginners", "beginner", "course", "courses", "tutorial", "certification", "certificate", "jobs", "job", "salary", "learn", "learning path", "pdf", "book", "books", "free", "meaning", "definition", "examples", "example", "interview questions", "github", "reddit", "youtube", "roadmap for students", "projects for students"];

/** Weaker noise: funding and deal news. Sometimes a useful signal, rarely a buyer's search. */
export const SOFT_NOISE_TERMS = ["raises", "raised", "funding", "series a", "series b", "series c", "seed round", "valuation", "ipo", "acquires", "acquisition", "merger", "invests", "investment in"];
