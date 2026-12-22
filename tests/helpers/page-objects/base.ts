import type { Page } from '@playwright/test';
import { waitForElement, fillInput, clickAndWait } from '../../fixtures/extension';

/**
 * Base Page Object with common methods and utilities
 */
export class BasePage {
    constructor(protected page: Page) { }

    /**
     * Wait for element to be visible
     */
    async waitFor(selector: string, timeout = 10000) {
        return waitForElement(this.page, selector, { timeout });
    }

    /**
     * Fill an input field
     */
    async fill(selector: string, value: string) {
        return fillInput(this.page, selector, value);
    }

    /**
     * Click an element
     */
    async click(selector: string, waitForNav = false) {
        return clickAndWait(this.page, selector, { waitForNavigation: waitForNav });
    }

    /**
     * Get text content of an element
     */
    async getText(selector: string): Promise<string> {
        const element = await this.page.locator(selector);
        return (await element.textContent()) || '';
    }

    /**
     * Check if element exists
     */
    async exists(selector: string): Promise<boolean> {
        try {
            await this.page.waitForSelector(selector, { timeout: 2000, state: 'attached' });
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Check if element is visible
     */
    async isVisible(selector: string): Promise<boolean> {
        try {
            await this.page.waitForSelector(selector, { timeout: 2000, state: 'visible' });
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Wait for navigation
     */
    async waitForNavigation() {
        await this.page.waitForLoadState('networkidle');
    }

    /**
     * Take screenshot
     */
    async screenshot(name: string) {
        await this.page.screenshot({
            path: `test-results/${name}-${Date.now()}.png`,
            fullPage: true,
        });
    }

    /**
     * Wait for a short time (for animations)
     */
    async waitShort(ms = 300) {
        await this.page.waitForTimeout(ms);
    }

    /**
     * Get button by text
     */
    getButtonByText(text: string) {
        return this.page.locator(`button:has-text("${text}")`);
    }

    /**
     * Get input by placeholder
     */
    getInputByPlaceholder(placeholder: string) {
        return this.page.locator(`input[placeholder*="${placeholder}"]`);
    }

    /**
     * Get element by test id (data-testid)
     */
    getByTestId(testId: string) {
        return this.page.locator(`[data-testid="${testId}"]`);
    }
}
