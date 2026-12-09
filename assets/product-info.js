if (!customElements.get('product-info')) {
  customElements.define(
    'product-info',
    class ProductInfo extends HTMLElement {
      abortController = undefined;
      onVariantChangeUnsubscriber = undefined;
      pendingRequestUrl = null;
      preProcessHtmlCallbacks = [];
      postProcessHtmlCallbacks = [];

      constructor() {
        super();
      }

      get variantSelectors() {
        return this.querySelector('variant-selects');
      }

      get sectionId() {
        return this.dataset.originalSection || this.dataset.section;
      }

      get pickupAvailability() {
        return this.querySelector(`pickup-availability`);
      }

      connectedCallback() {
        this.initializeProductSwapUtility();

        this.onVariantChangeUnsubscriber = FoxTheme.pubsub.subscribe(
          FoxTheme.pubsub.PUB_SUB_EVENTS.optionValueSelectionChange,
          this.handleOptionValueChange.bind(this)
        );

        // Motiyaar: preload the other variants the first time the customer touches the options.
        ['pointerenter', 'touchstart', 'focusin'].forEach((type) =>
          this.variantSelectors?.addEventListener(type, () => this.prefetchVariants(), { once: true, passive: true })
        );

        this.addEventListener('variant:changed', (event) => {
          this.updateMedia(event.detail.variant);
        });

        this.currentVariant = this.getSelectedVariant(this);
        if (this.currentVariant) {
          this.updateMedia(this.currentVariant);
        }
      }

      disconnectedCallback() {
        this.onVariantChangeUnsubscriber();
      }

      initializeProductSwapUtility() {
        this.postProcessHtmlCallbacks.push((newNode) => {
          window?.Shopify?.PaymentButton?.init();
          window?.ProductModel?.loadShopifyXR();
        });
      }

      handleOptionValueChange({ data: { event, target, selectedOptionValues } }) {
        if (!this.contains(event.target)) return;
        const productUrl = target.dataset.productUrl || this.pendingRequestUrl || this.dataset.url;
        const shouldSwapProduct = this.dataset.url !== productUrl;
        const shouldFetchFullPage = this.dataset.updateUrl === 'true' && shouldSwapProduct;
        const viewMode = this.dataset.viewMode || 'main-product';

        // Motiyaar: switch the variant instantly from the variant data already on the page, so the cart,
        // the Add to Cart button and the initial dropdown are correct immediately, even on a slow or
        // failed network request. The server response then only refreshes price/stock/badges.
        this.wantedVariantId = null;
        if (!shouldSwapProduct) {
          const localVariant = this.resolveVariantLocally();
          if (localVariant) {
            this.wantedVariantId = String(localVariant.id);
            this.currentVariant = localVariant;
            this.updateVariantInputs(localVariant.id);
            this.updateURL(productUrl, localVariant.id);
            this.setPricePending(true);
            const cached = this.variantHtmlCache && this.variantHtmlCache.get(this.wantedVariantId);
            if (cached) {
              this.abortController?.abort();
              this.requestSeq = (this.requestSeq || 0) + 1;
              this.handleUpdateProductInfo(productUrl, viewMode)(new DOMParser().parseFromString(cached, 'text/html'));
              return;
            }
          }
        }

        this.renderProductInfo({
          requestUrl: this.buildRequestUrlWithParams(productUrl, selectedOptionValues, shouldFetchFullPage),
          targetId: target.id,
          callback: shouldSwapProduct
            ? this.handleSwapProduct(productUrl, shouldFetchFullPage, viewMode)
            : this.handleUpdateProductInfo(productUrl, viewMode),
        });
      }

      // Motiyaar: find the selected variant from the page's variant JSON (option values in order).
      resolveVariantLocally() {
        const selects = this.variantSelectors;
        if (!selects) return null;
        let variants;
        try {
          variants = JSON.parse(selects.querySelector('[data-all-variant]')?.textContent || '[]');
        } catch (e) {
          return null;
        }
        const values = Array.from(selects.querySelectorAll('fieldset input:checked, select')).map((el) => el.value);
        return (
          variants.find(
            (variant) =>
              Array.isArray(variant.options) &&
              variant.options.length === values.length &&
              variant.options.every((option, index) => option === values[index])
          ) || null
        );
      }

      // Motiyaar: dim the price while the correct price for the newly selected variant is loading.
      setPricePending(pending) {
        const price = this.querySelector(`#price-${this.dataset.section}`);
        if (!price) return;
        price.style.transition = 'opacity 0.15s ease';
        price.style.opacity = pending ? '0.35' : '';
      }

      // Motiyaar: preload each variant's product info once (small products only) so later switches are instant.
      prefetchVariants() {
        if (this.variantsPrefetched || this.dataset.updateUrl === 'false') return;
        this.variantsPrefetched = true;
        let variants = [];
        try {
          variants = JSON.parse(this.querySelector('variant-selects [data-all-variant]')?.textContent || '[]');
        } catch (e) {
          return;
        }
        if (variants.length < 2 || variants.length > 12) return;
        this.variantHtmlCache = this.variantHtmlCache || new Map();
        const queue = variants.map((variant) => String(variant.id)).filter((id) => !this.variantHtmlCache.has(id));
        const next = () => {
          const id = queue.shift();
          if (!id) return;
          fetch(`${this.dataset.url}?variant=${id}&section_id=${this.sectionId}`)
            .then((response) => (response.ok ? response.text() : null))
            .then((text) => {
              if (text && text.includes('data-selected-variant')) this.variantHtmlCache.set(id, text);
            })
            .catch(() => {})
            .finally(() => setTimeout(next, 250));
        };
        next();
      }

      handleSwapProduct(productUrl, updateFullPage, viewMode) {
        return (html) => {
          const quickView = html.querySelector('#MainProduct-quick-view__content');
          if (quickView && viewMode === 'quick-view') {
            html = quickView.content.cloneNode(true);
          }
          const selector = updateFullPage ? "product-info[id^='MainProduct']" : 'product-info';
          const variant = this.getSelectedVariant(html.querySelector(selector));

          this.updateURL(productUrl, variant?.id);

          if (updateFullPage) {
            document.querySelector('head title').innerHTML = html.querySelector('head title').innerHTML;
            HTMLUpdateUtility.viewTransition(
              document.querySelector('main'),
              html.querySelector('main'),
              this.preProcessHtmlCallbacks,
              this.postProcessHtmlCallbacks
            );
            HTMLUpdateUtility.viewTransition(
              document.getElementById('shopify-section-sticky-atc-bar'),
              html.getElementById('shopify-section-sticky-atc-bar'),
              this.preProcessHtmlCallbacks,
              this.postProcessHtmlCallbacks
            );
          } else {
            HTMLUpdateUtility.viewTransition(
              this,
              html.querySelector('product-info'),
              this.preProcessHtmlCallbacks,
              this.postProcessHtmlCallbacks
            );
          }

          this.currentVariant = variant;
        };
      }

      handleUpdateProductInfo(productUrl, viewMode) {
        return (html) => {
          const quickView = html.querySelector('#MainProduct-quick-view__content');
          if (quickView && viewMode === 'quick-view') {
            html = quickView.content.cloneNode(true);
          }
          const variant = this.getSelectedVariant(html);

          this.pickupAvailability?.update(variant);
          this.updateOptionValues(html);
          this.updateURL(productUrl, variant?.id);
          this.updateShareUrl(variant?.id);
          this.updateVariantInputs(variant?.id);

          if (!variant) {
            this.setUnavailable();
            return;
          }

          this.updateMedia(variant);

          const updateSourceFromDestination = (id, shouldHide = (source) => false) => {
            const source = html.getElementById(`${id}-${this.sectionId}`);
            const destination = this.querySelector(`#${id}-${this.dataset.section}`);
            if (source && destination) {
              destination.innerHTML = source.innerHTML;
              destination.classList.toggle('hidden', shouldHide(source));
            }
          };

          updateSourceFromDestination('price');
          this.setPricePending(false);
          updateSourceFromDestination('Sku', ({ classList }) => classList.contains('hidden'));
          updateSourceFromDestination('Inventory', ({ innerText }) => innerText === '');
          updateSourceFromDestination('Badges', ({ classList }) => classList.contains('hidden'));

          HTMLUpdateUtility.viewTransition(
            document.querySelector(`#SizeChart-${this.sectionId}`),
            html.querySelector(`#SizeChart-${this.sectionId}`),
            this.preProcessHtmlCallbacks,
            this.postProcessHtmlCallbacks
          );

          const addButtonUpdated = html.getElementById(`ProductSubmitButton-${this.sectionId}`);
          this.toggleAddButton(
            addButtonUpdated ? addButtonUpdated.hasAttribute('disabled') : true,
            FoxTheme.variantStrings.soldOut
          );

          FoxTheme.pubsub.publish(FoxTheme.pubsub.PUB_SUB_EVENTS.variantChange, {
            data: {
              sectionId: this.sectionId,
              html,
              variant,
            },
          });
        };
      }

      buildRequestUrlWithParams(url, optionValues, shouldFetchFullPage = false) {
        const params = [];

        !shouldFetchFullPage && params.push(`section_id=${this.sectionId}`);

        if (optionValues.length) {
          params.push(`option_values=${optionValues.join(',')}`);
        }

        return `${url}?${params.join('&')}`;
      }

      getSelectedVariant(productInfoNode) {
        const selectedVariant = productInfoNode.querySelector('variant-selects [data-selected-variant]')?.innerHTML;
        return !!selectedVariant ? JSON.parse(selectedVariant) : null;
      }

      renderProductInfo({ requestUrl, targetId, callback }) {
        this.abortController?.abort();
        this.abortController = new AbortController();

        const requestId = (this.requestSeq = (this.requestSeq || 0) + 1);
        fetch(requestUrl, { signal: this.abortController.signal })
          .then((response) => {
            if (!response.ok) throw new Error('Product info request failed: ' + response.status);
            return response.text();
          })
          .then((responseText) => {
            if (requestId !== this.requestSeq) return; // a newer selection was made; ignore this response
            this.pendingRequestUrl = null;
            const html = new DOMParser().parseFromString(responseText, 'text/html');
            const responseVariant = this.getSelectedVariant(html);
            if (responseVariant) {
              this.variantHtmlCache = this.variantHtmlCache || new Map();
              this.variantHtmlCache.set(String(responseVariant.id), responseText);
            }
            // Never let a response for a different variant overwrite the customer's current choice.
            if (this.wantedVariantId && responseVariant && String(responseVariant.id) !== this.wantedVariantId) return;
            callback(html);
          })
          .then(() => {
            // set focus to last clicked option value
            document.querySelector(`#${targetId}`)?.focus();
          })
          .catch((error) => {
            if (error.name !== 'AbortError') {
              this.setPricePending(false);
              console.error(error);
            }
          });
      }

      updateOptionValues(html) {
        const variantSelects = html.querySelector('variant-selects');
        if (variantSelects) {
          HTMLUpdateUtility.viewTransition(this.variantSelectors, variantSelects, this.preProcessHtmlCallbacks);
        }
      }

      updateURL(url, variantId) {
        if (this.dataset.updateUrl === 'false') return;
        window.history.replaceState({}, '', `${url}${variantId ? `?variant=${variantId}` : ''}`);
      }

      updateVariantInputs(variantId) {
        document
          .querySelectorAll(`#product-form-${this.dataset.section}, #product-form-installment-${this.dataset.section}`)
          .forEach((productForm) => {
            const input = productForm.querySelector('input[name="id"]');
            input.value = variantId ?? '';
            input.dispatchEvent(new Event('change', { bubbles: true }));
          });
      }

      updateMedia(variant) {
        const productMedia = this.querySelector(`[id^="MediaGallery-${this.dataset.section}"]`);
        if (!productMedia) return; // Early return if productMedia is not found

        const setActiveMedia = () => {
          if (typeof productMedia.setActiveMedia === 'function') {
            productMedia.init();
            productMedia.setActiveMedia(variant);
            return true; // Indicate success
          }
          return false; // Indicate failure
        };

        if (!setActiveMedia()) {
          this.timer = setInterval(() => {
            if (setActiveMedia()) {
              clearInterval(this.timer);
            }
          }, 100);
        }
      }

      updateShareUrl(variantId) {
        if (!variantId) return;
        const shareButton = document.getElementById(`ProductShare-${this.dataset.section}`);
        if (!shareButton || !shareButton.updateUrl) return;
        shareButton.updateUrl(`${window.shopUrl}${this.dataset.url}?variant=${variantId}`);
      }

        toggleAddButton(disable = true, text, modifyClass = true) {
          const productForm = document.getElementById(`product-form-${this.dataset.section}`);
          if (!productForm) return;
          const addButton = productForm.querySelector('[name="add"]');
          const addButtonText = productForm.querySelector('[name="add"] > span');
          if (!addButton) return;

          // Get current variant from allVariants
          const currentVariantData = this.allVariants?.find((variant) => variant.id === this.currentVariant?.id);

          if (disable) {
            addButton.setAttribute('disabled', 'disabled');
            if (text) {
              // Check if variant has continue selling policy
              if (currentVariantData && currentVariantData.inventory_policy === 'continue') {
                addButtonText.textContent = 'Preorder';
                addButton.removeAttribute('disabled');
              } else {
                addButtonText.textContent = text;
              }
            }
          } else {
            addButton.removeAttribute('disabled');
            addButtonText.textContent = FoxTheme.variantStrings.addToCart;
          }

          if (!modifyClass) return;
        }

      setUnavailable() {
        const button = document.getElementById(`product-form-${this.dataset.section}`);
        const addButton = button.querySelector('[name="add"]');
        const addButtonText = button.querySelector('[name="add"] > span');
        const price = document.getElementById(`price-${this.dataset.section}`);
        const inventory = document.getElementById(`Inventory-${this.dataset.section}`);
        const sku = document.getElementById(`Sku-${this.dataset.section}`);

        if (!addButton) return;
        addButtonText.textContent = FoxTheme.variantStrings.unavailable;
        if (price) price.classList.add('hidden');
        if (inventory) inventory.classList.add('hidden');
        if (sku) sku.classList.add('hidden');
      }
    }
  );
}
