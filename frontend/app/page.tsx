import { LandingHeader, LandingFooter } from '@/components/shared/landing/navigation';
import { HeroSection } from '@/components/shared/landing/hero';
import { ProductPreview } from '@/components/shared/landing/product-preview';
import {
  FeaturesSection,
  BrandingShowcase,
  HowItWorksSection,
  SolutionsSection,
  FAQSection,
  FinalCTA,
} from '@/components/shared/landing/sections';
import './nexo-public.css';
export const metadata = {
  title: 'Nexo Comercial | Plataforma comercial modular',
  description:
    'Centraliza conversaciones, clientes y campañas en un espacio de trabajo con tu identidad visual.',
};
export const viewport = { themeColor: '#0b111a' };
export default function HomePage() {
  return (
    <div className="nexo">
      <LandingHeader />
      <main>
        <HeroSection />
        <ProductPreview />
        <FeaturesSection />
        <BrandingShowcase />
        <HowItWorksSection />
        <SolutionsSection />
        <FAQSection />
        <FinalCTA />
      </main>
      <LandingFooter />
    </div>
  );
}
