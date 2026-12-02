import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";

const faqs = [
  {
    question: "Is this perfume available in my preferred size?",
    answer:
      "Each perfume page shows availability by size. An unavailable size cannot be added to your cart.",
  },
  {
    question: "How do I pay for my order?",
    answer:
      "Review your full total at checkout and pay using an option Paystack offers. Your order status updates after we verify the payment. You can contact JPScents on WhatsApp for help.",
  },
  {
    question: "How is delivery arranged?",
    answer:
      "Select your state at checkout to see the delivery fee. JPScents will follow up about delivery after payment is confirmed.",
  },
  {
    question: "How long does the fragrance last?",
    answer:
      "Longevity varies by perfume, application, and skin. Ask JPScents about a specific perfume before ordering if this is important to you.",
  },
] as const;
export function Faqs() {
  return (
    <section className="bg-[#f7f3ea] px-5 py-[54px] lg:h-[820px] lg:bg-jp-surface lg:px-[104px] lg:py-[92px]">
      <div className="mx-auto max-w-[1232px]">
        <div className="lg:flex lg:items-end lg:justify-between">
          <div>
            <p className="hidden text-[11px] font-semibold uppercase tracking-[.18em] text-jp-olive lg:block">
              Useful before you order
            </p>
            <h2 className="font-display text-[38px] font-medium leading-[42px] lg:mt-3 lg:text-[54px]">
              Before you order
            </h2>
          </div>
          <p className="hidden w-[380px] text-sm leading-[23px] text-jp-text-secondary lg:block">
            Check availability by size and review delivery charges before you pay.
          </p>
        </div>
        <Accordion type="single" collapsible className="mt-6 border-t lg:mt-11">
          {faqs.map((item) => (
            <AccordionItem key={item.question} value={item.question}>
              <AccordionTrigger className="min-h-[62px] text-sm leading-5 lg:min-h-[94px] lg:font-display lg:text-2xl">
                {item.question}
              </AccordionTrigger>
              <AccordionContent className="pb-5 pr-8 text-[13px] leading-5 text-jp-text-secondary lg:max-w-3xl lg:pb-7 lg:text-sm lg:leading-6">
                {item.answer}
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </div>
    </section>
  );
}
