import { Injectable, Logger } from '@nestjs/common';
import handlebars from 'handlebars';
import { readFileSync, existsSync } from 'fs';
import { join, resolve } from 'path';

@Injectable()
export class TemplateService {
  private readonly logger = new Logger(TemplateService.name);
  private readonly templatesPath: string;
  private layoutTemplate: handlebars.TemplateDelegate;
  private readonly currentYear: number;

  constructor() {
    // Resolve template path - works in both dev and production
    // In dev: __dirname = src/common/email/services
    // In prod: __dirname = dist/common/email/services
    // Templates should be at: src/common/email/templates or dist/common/email/templates
    const prodPath = join(__dirname, '../templates');
    const devPath = join(__dirname, '../../../../src/common/email/templates');
    const cwdPath = resolve(process.cwd(), 'src/common/email/templates');

    // Try production path first (when running compiled code)
    if (existsSync(prodPath)) {
      this.templatesPath = prodPath;
      this.logger.debug(`Using production template path: ${prodPath}`);
    } else if (existsSync(devPath)) {
      // Fallback to development path
      this.templatesPath = devPath;
      this.logger.debug(`Using development template path: ${devPath}`);
    } else if (existsSync(cwdPath)) {
      // Last resort: try relative to process.cwd()
      this.templatesPath = cwdPath;
      this.logger.debug(`Using cwd template path: ${cwdPath}`);
    } else {
      // Will throw error with better message in loadLayoutTemplate
      this.templatesPath = prodPath;
      this.logger.warn(
        `Template path not found. Tried: ${prodPath}, ${devPath}, ${cwdPath}`,
      );
    }

    this.currentYear = new Date().getFullYear();

    // Register Handlebars helpers
    this.registerHandlebarsHelpers();

    // Load layout template
    this.loadLayoutTemplate();
  }

  private registerHandlebarsHelpers() {
    // Helper for equality comparison
    handlebars.registerHelper('eq', function (a: any, b: any) {
      return a === b;
    });
  }

  private loadLayoutTemplate() {
    try {
      const layoutPath = join(this.templatesPath, 'layout.hbs');
      const layoutSource = readFileSync(layoutPath, 'utf-8');
      this.layoutTemplate = handlebars.compile(layoutSource);
    } catch (error) {
      this.logger.error(`Failed to load layout template: ${String(error)}`);
      throw error;
    }
  }

  renderTemplate(
    templateName: string,
    context: Record<string, unknown>,
  ): string {
    try {
      const templatePath = join(this.templatesPath, `${templateName}.hbs`);
      const templateSource = readFileSync(templatePath, 'utf-8');
      const template = handlebars.compile(templateSource);

      // Render inside the layout so its inline partials stay local to this email.
      return this.layoutTemplate(
        {
          ...context,
          title: context.title || 'oneVone',
          year: this.currentYear,
        },
        { partials: { content: template } },
      ).trim();
    } catch (error) {
      this.logger.error(
        `Failed to render template ${templateName}: ${String(error)}`,
      );
      throw error;
    }
  }

  stripHtml(html: string): string {
    // Keep action destinations in text-only mail. Decode Handlebars escapes only
    // after removing markup so names and message previews remain literal text.
    return html
      .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(
        /<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/gi,
        (_, url: string, label: string) =>
          label === url ? url : `${label}: ${url}`,
      )
      .replace(/<br\s*\/?>|<\/(?:p|div|h1|tr)>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#x27;/g, "'")
      .replace(/&#x60;/g, '`')
      .replace(/&#x3D;/gi, '=')
      .replace(/&amp;/g, '&')
      .replace(/[ \t]+/g, ' ')
      .replace(/\s*\n\s*/g, '\n')
      .trim();
  }
}
