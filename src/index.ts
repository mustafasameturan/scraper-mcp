import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { chromium } from "playwright";

const server = new Server(
  { name: "scraper-mcp", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "scrape_page",
      description:
        "Scrapes a public webpage and returns its screenshot, cleaned HTML structure, and metadata. Use this to analyze and clone web pages into Next.js components.",
      inputSchema: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "The full URL of the page to scrape (e.g. https://example.com/about)",
          },
          fullPage: {
            type: "boolean",
            description: "Whether to take a full-page screenshot (default: true)",
            default: true,
          },
          waitFor: {
            type: "number",
            description: "Extra milliseconds to wait after page load for JS rendering (default: 1500)",
            default: 1500,
          },
        },
        required: ["url"],
      },
    },
    {
      name: "scrape_element",
      description:
        "Scrapes a specific element from a page using a CSS selector. Useful for isolating a navbar, footer, or section.",
      inputSchema: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "The full URL of the page",
          },
          selector: {
            type: "string",
            description: "CSS selector of the element to capture (e.g. 'nav', 'footer', '.hero-section')",
          },
          waitFor: {
            type: "number",
            description: "Extra milliseconds to wait after page load (default: 1500)",
            default: 1500,
          },
        },
        required: ["url", "selector"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  if (name === "scrape_page") {
    return await scrapePage(
      args?.url as string,
      (args?.fullPage as boolean) ?? true,
      (args?.waitFor as number) ?? 1500
    );
  }

  if (name === "scrape_element") {
    return await scrapeElement(
      args?.url as string,
      args?.selector as string,
      (args?.waitFor as number) ?? 1500
    );
  }

  throw new Error(`Unknown tool: ${name}`);
});

async function scrapePage(url: string, fullPage: boolean, waitFor: number) {
  const browser = await chromium.launch({ headless: true });

  try {
    const page = await browser.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
    await page.waitForTimeout(waitFor);

    // Screenshot
    const screenshotBuffer = await page.screenshot({ fullPage });
    const screenshotBase64 = screenshotBuffer.toString("base64");

    // Cleaned HTML - script/style taglarını kaldır, okunabilir DOM al
    const cleanedHtml = await page.evaluate(() => {
      const clone = document.documentElement.cloneNode(true) as HTMLElement;

      // Gereksiz elementleri kaldır
      const toRemove = clone.querySelectorAll(
        "script, style, link[rel='stylesheet'], noscript, iframe, svg defs"
      );
      toRemove.forEach((el) => el.remove());

      // Inline style'ları temizle (çok uzun olanları)
      const allEls = clone.querySelectorAll("[style]");
      allEls.forEach((el) => {
        const style = el.getAttribute("style") || "";
        if (style.length > 200) el.removeAttribute("style");
      });

      return clone.outerHTML;
    });

    // Meta bilgileri
    const meta = await page.evaluate(() => {
      const getMeta = (name: string) =>
        document.querySelector(`meta[name="${name}"]`)?.getAttribute("content") ||
        document.querySelector(`meta[property="${name}"]`)?.getAttribute("content") ||
        "";

      return {
        title: document.title,
        description: getMeta("description") || getMeta("og:description"),
        ogImage: getMeta("og:image"),
        viewport: `${window.innerWidth}x${window.innerHeight}`,
        url: window.location.href,
      };
    });

    // Tailwind için renk ve font ipuçları
    const designTokens = await page.evaluate(() => {
      const body = document.body;
      const computed = window.getComputedStyle(body);
      return {
        backgroundColor: computed.backgroundColor,
        color: computed.color,
        fontFamily: computed.fontFamily,
        fontSize: computed.fontSize,
      };
    });

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ meta, designTokens }, null, 2),
        },
        {
          type: "text",
          text: `\n\n--- CLEANED HTML (${cleanedHtml.length} chars) ---\n${cleanedHtml.substring(0, 50000)}${cleanedHtml.length > 50000 ? "\n\n[HTML truncated at 50k chars]" : ""}`,
        },
        {
          type: "image",
          data: screenshotBase64,
          mimeType: "image/png",
        },
      ],
    };
  } finally {
    await browser.close();
  }
}

async function scrapeElement(url: string, selector: string, waitFor: number) {
  const browser = await chromium.launch({ headless: true });

  try {
    const page = await browser.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
    await page.waitForTimeout(waitFor);

    // Element var mı?
    const element = await page.$(selector);
    if (!element) {
      return {
        content: [
          {
            type: "text",
            text: `Element not found for selector: "${selector}" on ${url}`,
          },
        ],
      };
    }

    // Element screenshot
    const screenshotBuffer = await element.screenshot();
    const screenshotBase64 = screenshotBuffer.toString("base64");

    // Element HTML
    const elementHtml = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      return el ? el.outerHTML : "";
    }, selector);

    // Element computed styles (üst seviye)
    const elementStyles = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return {};
      const computed = window.getComputedStyle(el);
      return {
        display: computed.display,
        flexDirection: computed.flexDirection,
        justifyContent: computed.justifyContent,
        alignItems: computed.alignItems,
        backgroundColor: computed.backgroundColor,
        color: computed.color,
        padding: computed.padding,
        margin: computed.margin,
        width: computed.width,
        height: computed.height,
        position: computed.position,
      };
    }, selector);

    return {
      content: [
        {
          type: "text",
          text: `Selector: ${selector}\nURL: ${url}\n\nComputed Styles:\n${JSON.stringify(elementStyles, null, 2)}`,
        },
        {
          type: "text",
          text: `\n\n--- ELEMENT HTML ---\n${elementHtml.substring(0, 30000)}`,
        },
        {
          type: "image",
          data: screenshotBase64,
          mimeType: "image/png",
        },
      ],
    };
  } finally {
    await browser.close();
  }
}

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Scraper MCP server running on stdio");
}

main().catch(console.error);